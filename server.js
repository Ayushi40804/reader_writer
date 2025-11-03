var express = require('express'),
    app = express(),
    server = require('http').createServer(app),
    io = require('socket.io').listen(server),
    users = [];

// Reader-Writer state using semaphores (mutex + wrt) and readcount
var readcount = 0;
var writer = null;
var readers = new Set(); // track sockets (by id) that currently hold a read lock

// simple semaphore implementation
function Semaphore() {
    this.locked = false;
    this.queue = [];
}
Semaphore.prototype.wait = function(acquirer, cb) {
    if (!this.locked) {
        this.locked = true;
        try { cb(); } catch (e) { /* swallow */ }
    } else {
        // store the socket so we can remove it if disconnect
        this.queue.push({ socket: acquirer, cb: cb });
    }
};
Semaphore.prototype.signal = function() {
    if (this.queue.length > 0) {
        var item = this.queue.shift();
        try { item.cb(); } catch (e) { /* swallow */ }
        // locked remains true because the lock is effectively transferred to the callback actor
    } else {
        this.locked = false;
    }
};
Semaphore.prototype.removeWaitingSocket = function(sock) {
    this.queue = this.queue.filter(function(it){ return it.socket !== sock; });
};

var mutex = new Semaphore();
var wrt = new Semaphore();

// static files
app.use('/', express.static(__dirname + '/src'));
server.listen(process.env.PORT || 3000);

io.sockets.on('connection', function(socket) {

    // new user login
    socket.on('login', function(nickname) {
        if (users.indexOf(nickname) > -1) {
            socket.emit('nickExisted');
        } else {
            socket.nickname = nickname;
            users.push(nickname);
            socket.emit('loginSuccess');
            io.sockets.emit('system', nickname, users.length, 'login');
        }
    });

    // Reader: entry -> wait(mutex); readcount++; if readcount==1 wait(wrt); signal(mutex);
    socket.on('acquireRead', function() {
        // if this socket already holds a read lock, reply idempotently
        if (readers.has(socket.id)) {
            socket.emit('readGranted');
            return;
        }

        mutex.wait(socket, function() {
            readcount++;

            if (readcount === 1) {
                // first reader acquires wrt to block writers
                wrt.wait(socket, function() {
                    readers.add(socket.id);
                    mutex.signal();
                    socket.emit('readGranted');
                    io.sockets.emit('system', socket.nickname || 'A user', readcount, 'readGranted');
                });
            } else {
                // subsequent readers proceed immediately
                readers.add(socket.id);
                mutex.signal();
                socket.emit('readGranted');
                io.sockets.emit('system', socket.nickname || 'A user', readcount, 'readGranted');
            }
        });
    });

    // Reader exit -> wait(mutex); readcount--; if readcount==0 signal(wrt); signal(mutex);
    socket.on('releaseRead', function() {
        // If client didn't have a read lock, ignore
        if (!readers.has(socket.id)) {
            // idempotent: nothing to release
            return;
        }

        mutex.wait(socket, function() {
            // remove this reader record
            if (readers.has(socket.id)) readers.delete(socket.id);

            if (readcount > 0) readcount--;
            if (readcount === 0) {
                // last reader releases writers
                wrt.signal();
                io.sockets.emit('system', socket.nickname || 'A user', readcount, 'readReleased');
            }
            mutex.signal();
        });
    });

    // Writer: entry -> wait(wrt); exclusive access
    socket.on('acquireWrite', function() {
        // Prevent double-acquire by same socket
        if (writer === socket.id) {
            socket.emit('writeGranted');
            return;
        }
        wrt.wait(socket, function() {
            writer = socket.id;
            socket.emit('writeGranted');
            io.sockets.emit('system', socket.nickname || 'A user', readcount, 'writeGranted');
        });
    });

    // Writer exit -> signal(wrt)
    socket.on('releaseWrite', function() {
        if (writer === socket.id) {
            writer = null;
            wrt.signal();
            io.sockets.emit('system', socket.nickname || 'A user', readcount, 'writeReleased');
        } else {
            // remove this socket from waiting queue if it cancelled while waiting
            wrt.removeWaitingSocket(socket);
        }
    });

    // user leaves
    socket.on('disconnect', function() {
        // remove nickname robustly
        if (socket.nickname != null) {
            var idx = users.indexOf(socket.nickname);
            if (idx !== -1) users.splice(idx, 1);
            socket.broadcast.emit('system', socket.nickname, users.length, 'logout');
        }

        try {
            // If this socket was the active writer, release the write lock
            if (writer === socket.id) {
                writer = null;
                wrt.signal();
            }

            // Remove from waiting queues
            mutex.removeWaitingSocket(socket);
            wrt.removeWaitingSocket(socket);

            // If this socket was a reader, remove and adjust readcount & possible wrt signal
            if (readers.has(socket.id)) {
                // We must decrement readcount safely under mutex
                mutex.wait(socket, function() {
                    readers.delete(socket.id);
                    if (readcount > 0) readcount--;
                    if (readcount === 0) {
                        wrt.signal();
                        io.sockets.emit('system', socket.nickname || 'A user', readcount, 'readReleased');
                    }
                    mutex.signal();
                });
            }
        } catch (e) { /* ignore cleanup errors */ }
    });

    // new message get
    socket.on('postMsg', function(msg, color) {
        // only current writer can post
        if (writer !== socket.id) {
            socket.emit('actionDenied', 'You do not hold the write lock. Acquire it before sending.');
            return;
        }
        socket.broadcast.emit('newMsg', socket.nickname, msg, color);
        socket.emit('newMsg', 'me', msg, color);
    });

    // new image get
    socket.on('img', function(imgData, color) {
        if (writer !== socket.id) {
            socket.emit('actionDenied', 'You do not hold the write lock. Acquire it before sending.');
            return;
        }
        socket.broadcast.emit('newImg', socket.nickname, imgData, color);
        socket.emit('newImg', 'me', imgData, color);
    });
});
