window.onload = function() {
    var app = new CNProject();
    app.init();
};

var CNProject = function() {
    this.socket = null;
    this.role = localStorage.getItem('cn_role') || 'writer'; // 'writer' or 'reader'
    this.readGranted = false;
    this.writeGranted = false;

    // UI nodes for lock info
    this.lockBadge = null;
    this.lockText = null;
    this.readerCountNode = null;
    this.writerNameNode = null;
};

CNProject.prototype = {
    init: function() {
        var that = this;
        this.socket = io.connect();

        // cache UI nodes
        this.lockBadge = document.getElementById('lockBadge');
        this.lockText = document.getElementById('lockText');
        this.readerCountNode = document.getElementById('readerCount');
        this.writerNameNode = document.getElementById('writerName');

        // Initialize role toggle UI
        var roleToggle = document.getElementById('roleToggle');
        if (roleToggle) {
            roleToggle.textContent = that.role === 'writer' ? 'Writer' : 'Reader';
            roleToggle.classList.toggle('reader', that.role === 'reader');
            roleToggle.addEventListener('click', function() {
                var previous = that.role;
                that.role = that.role === 'writer' ? 'reader' : 'writer';
                localStorage.setItem('cn_role', that.role);
                roleToggle.textContent = that.role === 'writer' ? 'Writer' : 'Reader';
                roleToggle.classList.toggle('reader', that.role === 'reader');
                // release previous locks and request new
                if (previous === 'writer') {
                    // moving away from writer -> release write then acquire read
                    that._releaseWrite(function() { that._acquireRead(); });
                } else {
                    // moving away from reader -> release read then acquire write
                    that._releaseRead(function() { that._acquireWrite(); });
                }
                that._updateRoleUI();
                that._displayNewMsg('system', 'Switched to ' + that.role + ' mode', 'red');
            }, false);
        }
        that._updateRoleUI();

        this.socket.on('connect', function() {
            document.getElementById('info').textContent = 'get yourself a nickname :)';
            document.getElementById('nickWrapper').style.display = 'block';
            document.getElementById('nicknameInput').focus();
        });

        this.socket.on('nickExisted', function() {
            document.getElementById('info').textContent = '!nickname is taken, choose another pls';
        });

        this.socket.on('loginSuccess', function() {
            document.title = 'cnproject | ' + document.getElementById('nicknameInput').value;
            document.getElementById('loginWrapper').style.display = 'none';
            document.getElementById('messageInput').focus();
            // After login, acquire role lock automatically
            if (that.role === 'writer') that._acquireWrite();
            else that._acquireRead();
        });

        // system used for login/logout and server lock broadcasts
        this.socket.on('system', function(nickName, userCount, type) {
            // login/logout messages handled here
            if (type === 'login' || type === 'logout') {
                var msg = nickName + (type === 'login' ? ' joined' : ' left');
                that._displayNewMsg('system', msg, 'red');
                document.getElementById('status').textContent =
                    userCount + (userCount > 1 ? ' users' : ' user') + ' online';
                return;
            }

            // lock broadcasts from server may use types like readGranted/writeGranted
            if (type === 'readGranted') {
                // userCount sent is current reader count
                if (that.readerCountNode) that.readerCountNode.textContent = 'Readers: ' + userCount;
                that._setGlobalLock('reader', 'Read mode active');
            } else if (type === 'writeGranted') {
                if (that.writerNameNode) that.writerNameNode.textContent = 'Writer: ' + (nickName || '—');
                if (that.readerCountNode) that.readerCountNode.textContent = 'Readers: ' + userCount;
                that._setGlobalLock('writer', 'Writer active: ' + (nickName || 'A user'));
            }
        });

        // Lock-related responses for this client
        this.socket.on('readGranted', function() {
            that.readGranted = true;
            that._displayNewMsg('system', 'Read lock granted — you can view.', 'red');
            that._updateRoleUI();
            that._setGlobalLock('reader', 'You are reading');
        });
        this.socket.on('readPending', function() {
            that.readGranted = false;
            that._displayNewMsg('system', 'Read request pending (waiting for writers).', 'red');
            that._updateRoleUI();
            that._setGlobalLock('idle', 'Read pending');
        });
        this.socket.on('writeGranted', function() {
            that.writeGranted = true;
            that._displayNewMsg('system', 'Write lock granted — you can send messages/images.', 'red');
            that._updateRoleUI();
            that._setGlobalLock('writer', 'You hold write lock');
            if (that.writerNameNode) that.writerNameNode.textContent = 'Writer: ' + (that.socket && that.socket.id ? (document.getElementById('nicknameInput') ? document.getElementById('nicknameInput').value : 'me') : 'me');
        });
        this.socket.on('writePending', function() {
            that.writeGranted = false;
            that._displayNewMsg('system', 'Write request queued — waiting for readers/writers to finish.', 'red');
            that._updateRoleUI();
            that._setGlobalLock('idle', 'Write pending');
        });
        this.socket.on('actionDenied', function(reason) {
            that._displayNewMsg('system', reason || 'Action denied by server', 'red');
        });

        this.socket.on('newMsg', function(user, msg, color) {
            that._displayNewMsg(user, msg, color);
        });

        this.socket.on('newImg', function(user, img, color) {
            that._displayImage(user, img, color);
        });

        document.getElementById('loginBtn').addEventListener('click', function() {
            var nickName = document.getElementById('nicknameInput').value;
            if (nickName.trim().length !== 0) {
                that.socket.emit('login', nickName);
            } else {
                document.getElementById('nicknameInput').focus();
            }
        }, false);

        document.getElementById('nicknameInput').addEventListener('keyup', function(e) {
            if (e.keyCode === 13) {
                var nickName = document.getElementById('nicknameInput').value;
                if (nickName.trim().length !== 0) {
                    that.socket.emit('login', nickName);
                }
            }
        }, false);

        document.getElementById('sendBtn').addEventListener('click', function() {
            if (that.role === 'reader') {
                that._displayNewMsg('system', 'You are in reader mode — switch to Writer to send messages.', 'red');
                return;
            }
            // Ensure write lock is held
            if (!that.writeGranted) {
                that._displayNewMsg('system', 'You must acquire the write lock before sending.', 'red');
                return;
            }
            var messageInput = document.getElementById('messageInput'),
                msg = messageInput.value,
                color = '#e6eef3';
            messageInput.value = '';
            messageInput.focus();
            if (msg.trim().length !== 0) {
                that.socket.emit('postMsg', msg, color);
                that._displayNewMsg('me', msg, color);
            }
        }, false);

        document.getElementById('messageInput').addEventListener('keyup', function(e) {
            var messageInput = document.getElementById('messageInput'),
                msg = messageInput.value,
                color = '#e6eef3';
            if (e.keyCode === 13 && msg.trim().length !== 0) {
                if (that.role === 'reader') {
                    that._displayNewMsg('system', 'You are in reader mode — switch to Writer to send messages.', 'red');
                    return;
                }
                if (!that.writeGranted) {
                    that._displayNewMsg('system', 'You must acquire the write lock before sending.', 'red');
                    return;
                }
                messageInput.value = '';
                that.socket.emit('postMsg', msg, color);
                that._displayNewMsg('me', msg, color);
            }
        }, false);

        document.getElementById('clearBtn').addEventListener('click', function() {
            document.getElementById('history').innerHTML = '';
        }, false);

        document.getElementById('sendImage').addEventListener('change', function() {
            if (that.role === 'reader') {
                that._displayNewMsg('system', 'You are in reader mode — switch to Writer to send images.', 'red');
                this.value = '';
                return;
            }
            if (!that.writeGranted) {
                that._displayNewMsg('system', 'You must acquire the write lock before sending images.', 'red');
                this.value = '';
                return;
            }
            if (this.files.length !== 0) {
                var file = this.files[0],
                    reader = new FileReader(),
                    color = '#e6eef3';
                if (!reader) {
                    that._displayNewMsg('system', '!your browser doesn\'t support FileReader', 'red');
                    this.value = '';
                    return;
                }
                reader.onload = function(e) {
                    that.socket.emit('img', e.target.result, color);
                    that._displayImage('me', e.target.result, color);
                };
                reader.readAsDataURL(file);
            }
        }, false);

        // release locks on page unload
        window.addEventListener('beforeunload', function() {
            if (that.writeGranted) that.socket.emit('releaseWrite');
            if (that.readGranted) that.socket.emit('releaseRead');
        });
    },

    _acquireRead: function() {
        if (!this.socket) return;
        this.socket.emit('acquireRead');
    },
    _releaseRead: function(cb) {
        if (!this.socket) { if (cb) cb(); return; }
        if (this.readGranted) this.socket.emit('releaseRead');
        this.readGranted = false;
        if (cb) cb();
        this._setGlobalLock('idle', 'Read released');
    },
    _acquireWrite: function() {
        if (!this.socket) return;
        this.socket.emit('acquireWrite');
    },
    _releaseWrite: function(cb) {
        if (!this.socket) { if (cb) cb(); return; }
        if (this.writeGranted) this.socket.emit('releaseWrite');
        this.writeGranted = false;
        if (cb) cb();
        this._setGlobalLock('idle', 'Write released');
    },

    _setGlobalLock: function(state, text) {
        // state: 'idle' | 'reader' | 'writer'
        if (!this.lockBadge || !this.lockText) return;
        this.lockBadge.classList.remove('idle','reader','writer');
        this.lockBadge.classList.add(state || 'idle');
        this.lockText.textContent = text || (state === 'reader' ? 'Read' : (state === 'writer' ? 'Write' : 'Idle'));
    },

    _updateRoleUI: function() {
        var isReader = this.role === 'reader';
        var messageInput = document.getElementById('messageInput');
        var sendBtn = document.getElementById('sendBtn');
        var sendImage = document.getElementById('sendImage');
        if (messageInput) {
            // disable input unless write lock is held or in reader mode where sending is disabled
            messageInput.disabled = isReader || !this.writeGranted;
            messageInput.placeholder = isReader ? 'Reader mode — sending disabled' : (this.writeGranted ? 'enter to send' : 'Waiting for write lock...');
            messageInput.classList.toggle('disabled', isReader || !this.writeGranted);
        }
        if (sendBtn) {
            sendBtn.disabled = isReader || !this.writeGranted;
            sendBtn.classList.toggle('disabled', isReader || !this.writeGranted);
        }
        if (sendImage) {
            sendImage.disabled = isReader || !this.writeGranted;
        }
    },

    _displayNewMsg: function(user, msg, color) {
        var container = document.getElementById('history'),
            msgToDisplay = document.createElement('p'),
            date = new Date().toTimeString().substr(0, 8);
        msgToDisplay.style.color = color || '#e6eef3';
        msgToDisplay.innerHTML = user + '<span class="timespan">(' + date + '): </span>' + msg;
        container.appendChild(msgToDisplay);
        container.scrollTop = container.scrollHeight;
    },

    _displayImage: function(user, imgData, color) {
        var container = document.getElementById('history'),
            msgToDisplay = document.createElement('p'),
            date = new Date().toTimeString().substr(0, 8);
        msgToDisplay.style.color = color || '#e6eef3';
        msgToDisplay.innerHTML =
            user + '<span class="timespan">(' + date + '): </span><br/>' +
            '<a href="' + imgData + '" target="_blank"><img src="' + imgData + '"/></a>';
        container.appendChild(msgToDisplay);
        container.scrollTop = container.scrollHeight;
    }
};
