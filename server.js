var express = require('express'),
    app = express(),
    server = require('http').createServer(app),
    io = require('socket.io').listen(server),
    users = [];

// Reader-Writer lock state
// readers: Set of socket ids currently reading
// writer: socket id of current writer (null if none)
// waitingWriters: FIFO queue of socket objects waiting for write lock
// waitingReaders: FIFO queue of socket objects waiting for read lock (kept for fairness)
var readers = new Set();
var writer = null;
var waitingWriters = [];
var waitingReaders = [];

//specify the html we will use
app.use('/', express.static(__dirname + '/src'));
//bind the server to the 80 port
//server.listen(3000);//for local test
server.listen(process.env.PORT || 3000);//publish to heroku
//server.listen(process.env.OPENSHIFT_NODEJS_PORT || 3000);//publish to openshift
//console.log('server started on port'+process.env.PORT || 3000);
//handle the socket
io.sockets.on('connection', function(socket) {
    // Helper functions for lock management
    function grantNextWriter() {
        if (writer !== null) return;
        if (waitingWriters.length > 0) {
            var w = waitingWriters.shift();
            writer = w.id;
            w.emit('writeGranted');
            io.sockets.emit('system', w.nickname || 'A user', readers.size, 'writeGranted');
        }
    }
    function grantWaitingReaders() {
        // grant all waiting readers (no writer pending)
        while (waitingReaders.length > 0 && writer === null && waitingWriters.length === 0) {
            var r = waitingReaders.shift();
            readers.add(r.id);
            r.emit('readGranted');
            io.sockets.emit('system', r.nickname || 'A user', readers.size, 'readGranted');
        }
    }

    //new user login
    socket.on('login', function(nickname) {
        if (users.indexOf(nickname) > -1) {
            socket.emit('nickExisted');
        } else {
            //socket.userIndex = users.length;
            socket.nickname = nickname;
            users.push(nickname);
            socket.emit('loginSuccess');
            io.sockets.emit('system', nickname, users.length, 'login');
        };
    });

    // Reader/Writer lock events
    socket.on('acquireRead', function() {
        // If there's an active writer OR writers are waiting, block new readers (writer-preference)
        if (writer !== null || waitingWriters.length > 0) {
            // enqueue and notify pending state
            if (waitingReaders.indexOf(socket) === -1) waitingReaders.push(socket);
            socket.emit('readPending');
        } else {
            readers.add(socket.id);
            socket.emit('readGranted');
            io.sockets.emit('system', socket.nickname || 'A user', readers.size, 'readGranted');
        }
    });

    socket.on('releaseRead', function() {
        if (readers.has(socket.id)) {
            readers.delete(socket.id);
        }
        // remove from waitingReaders if present
        var idx = waitingReaders.indexOf(socket);
        if (idx !== -1) waitingReaders.splice(idx, 1);
        // if no readers left, try grant a waiting writer
        if (readers.size === 0) {
            grantNextWriter();
        }
    });

    socket.on('acquireWrite', function() {
        // If no readers and no active writer, grant immediately
        if (writer === null && readers.size === 0) {
            writer = socket.id;
            socket.emit('writeGranted');
            io.sockets.emit('system', socket.nickname || 'A user', readers.size, 'writeGranted');
        } else {
            // enqueue writer
            if (waitingWriters.indexOf(socket) === -1) waitingWriters.push(socket);
            socket.emit('writePending');
        }
    });

    socket.on('releaseWrite', function() {
        if (writer === socket.id) {
            writer = null;
            // after writer releases, priority to next writer, otherwise grant waiting readers
            if (waitingWriters.length > 0) {
                grantNextWriter();
            } else {
                grantWaitingReaders();
            }
        } else {
            // ensure socket removed from waiting queue if it abandons request
            var idx = waitingWriters.indexOf(socket);
            if (idx !== -1) waitingWriters.splice(idx, 1);
        }
    });

    //user leaves
    socket.on('disconnect', function() {
        if (socket.nickname != null) {
            //users.splice(socket.userIndex, 1);
            users.splice(users.indexOf(socket.nickname), 1);
            socket.broadcast.emit('system', socket.nickname, users.length, 'logout');
        }
        // Clean up locks on disconnect
        if (readers.has(socket.id)) {
            readers.delete(socket.id);
        }
        var wi = waitingWriters.indexOf(socket);
        if (wi !== -1) waitingWriters.splice(wi, 1);
        var ri = waitingReaders.indexOf(socket);
        if (ri !== -1) waitingReaders.splice(ri, 1);
        if (writer === socket.id) {
            writer = null;
            // try to grant next
            if (waitingWriters.length > 0) grantNextWriter(); else grantWaitingReaders();
        }
    });

    //new message get
    socket.on('postMsg', function(msg, color) {
        // only current writer can post
        if (writer !== socket.id) {
            socket.emit('actionDenied', 'You do not hold the write lock. Acquire it before sending.');
            return;
        }
        // broadcast message as before
        socket.broadcast.emit('newMsg', socket.nickname, msg, color);
        socket.emit('newMsg', 'me', msg, color); // echo back to sender if desired
    });
    //new image get
    socket.on('img', function(imgData, color) {
        if (writer !== socket.id) {
            socket.emit('actionDenied', 'You do not hold the write lock. Acquire it before sending.');
            return;
        }
        socket.broadcast.emit('newImg', socket.nickname, imgData, color);
        socket.emit('newImg', 'me', imgData, color);
    });
});
