// Lobby management
let socket = null;
let currentRoom = null;
let isHost = false;

// Initialize socket connection
function initSocket() {
    socket = io();
    
    socket.on('connect', () => {
        console.log('Connected to server');
        showStatus('Подключено к серверу', 'success');
    });
    
    socket.on('disconnect', () => {
        console.log('Disconnected from server');
        showStatus('Отключено от сервера', 'error');
    });
    
    socket.on('error', (data) => {
        showStatus(data.message, 'error');
    });
    
    socket.on('roomCreated', (data) => {
        currentRoom = data.room;
        isHost = true;
        // Save playerId for reconnection
        if (data.playerId) {
            localStorage.setItem('multiplayerPlayerId', data.playerId);
        }
        localStorage.setItem('multiplayerRoomId', data.roomId);
        showWaitingRoom(data.roomId, data.room);
        showStatus('Комната создана! Ожидание второго игрока...', 'success');
    });
    
    socket.on('playerJoined', (data) => {
        currentRoom = data.room;
        updatePlayerList(data.room);
        
        // Save playerId - prioritize the one from event, then find by socketId
        if (data.playerId) {
            localStorage.setItem('multiplayerPlayerId', data.playerId);
            console.log('Saved playerId from event:', data.playerId);
        } else {
            const myPlayer = data.room.players.find(p => p.socketId === socket.id);
            if (myPlayer) {
                localStorage.setItem('multiplayerPlayerId', myPlayer.id);
                console.log('Saved my playerId from room:', myPlayer.id);
            }
        }
        
        if (isHost) {
            document.getElementById('startGameBtn').disabled = false;
            showStatus('Игрок присоединился! Можно начинать игру.', 'success');
        } else {
            showStatus('Вы присоединились к комнате! Ожидание начала игры...', 'success');
        }
    });
    
    socket.on('playerLeft', (data) => {
        currentRoom = data.room;
        updatePlayerList(data.room);
        if (isHost) {
            document.getElementById('startGameBtn').disabled = true;
            showStatus('Игрок покинул комнату', 'info');
        }
    });
    
    socket.on('gameStarted', (data) => {
        console.log('Game started event received in lobby:', data);
        // Save playerId and room info to localStorage before redirect
        const myPlayer = data.room.players.find(p => p.socketId === socket.id);
        console.log('My player in room:', myPlayer);
        if (myPlayer) {
            localStorage.setItem('multiplayerPlayerId', myPlayer.id);
            console.log('Saved playerId to localStorage:', myPlayer.id);
        } else {
            // Try to find by existing playerId
            const existingPlayerId = localStorage.getItem('multiplayerPlayerId');
            if (existingPlayerId) {
                const playerById = data.room.players.find(p => p.id === existingPlayerId);
                if (playerById) {
                    localStorage.setItem('multiplayerPlayerId', playerById.id);
                    console.log('Saved existing playerId to localStorage:', playerById.id);
                }
            }
        }
        localStorage.setItem('multiplayerRoomId', data.room.id);
        
        // Small delay to ensure localStorage is saved
        setTimeout(() => {
            const playerId = localStorage.getItem('multiplayerPlayerId');
            console.log('Redirecting with playerId:', playerId);
            // Redirect to game page
            window.location.href = `game.html?room=${data.room.id}&player=${playerId || socket.id}`;
        }, 100);
    });
    
    socket.on('roomList', (rooms) => {
        updateRoomList(rooms);
    });
}

// Tab switching
document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        
        // Update buttons
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        // Update content
        document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
        document.getElementById(`${tab}Tab`).classList.add('active');
        
        // Refresh room list if joining
        if (tab === 'join') {
            refreshRoomList();
        }
    });
});

// Create room
document.getElementById('createRoomBtn').addEventListener('click', () => {
    const playerName = document.getElementById('createPlayerName').value.trim();
    if (!playerName) {
        showStatus('Введите ваше имя', 'error');
        return;
    }
    
    socket.emit('createRoom', playerName);
});

// Join room by code
document.getElementById('joinRoomBtn').addEventListener('click', () => {
    const playerName = document.getElementById('joinPlayerName').value.trim();
    const roomCode = document.getElementById('roomCodeInput').value.trim().toUpperCase();
    
    if (!playerName) {
        showStatus('Введите ваше имя', 'error');
        return;
    }
    
    if (!roomCode) {
        showStatus('Введите код комнаты', 'error');
        return;
    }
    
    socket.emit('joinRoom', { roomId: roomCode, playerName });
});

// Start game
document.getElementById('startGameBtn')?.addEventListener('click', () => {
    if (!isHost) return;
    socket.emit('startGame');
});

// Refresh room list
document.getElementById('refreshRoomsBtn').addEventListener('click', () => {
    refreshRoomList();
});

function refreshRoomList() {
    socket.emit('getRoomList');
}

function showWaitingRoom(roomId, room) {
    document.querySelector('.create-room-form').style.display = 'none';
    document.getElementById('waitingRoom').style.display = 'block';
    document.getElementById('roomCode').textContent = roomId;
    updatePlayerList(room);
}

function updatePlayerList(room) {
    const playerList = document.getElementById('playerList');
    playerList.innerHTML = '';
    
    room.players.forEach(player => {
        const div = document.createElement('div');
        div.className = 'player-item';
        div.textContent = `${player.name} (${player.color === 'white' ? 'Белый' : 'Черный'})`;
        playerList.appendChild(div);
    });
}

function updateRoomList(rooms) {
    const roomList = document.getElementById('roomList');
    roomList.innerHTML = '';
    
    if (rooms.length === 0) {
        roomList.innerHTML = '<p style="text-align: center; padding: 20px; color: #666;">Нет доступных комнат</p>';
        return;
    }
    
    rooms.forEach(room => {
        const div = document.createElement('div');
        div.className = 'room-item';
        
        const info = document.createElement('div');
        info.className = 'room-info';
        info.innerHTML = `
            <div class="room-name">Комната ${room.id}</div>
            <div class="room-players">Игроков: ${room.players}/2 | Хост: ${room.host}</div>
        `;
        
        const joinBtn = document.createElement('button');
        joinBtn.className = 'join-btn';
        joinBtn.textContent = 'Присоединиться';
        joinBtn.addEventListener('click', () => {
            const playerName = document.getElementById('joinPlayerName').value.trim();
            if (!playerName) {
                showStatus('Введите ваше имя', 'error');
                return;
            }
            socket.emit('joinRoom', { roomId: room.id, playerName });
        });
        
        div.appendChild(info);
        div.appendChild(joinBtn);
        roomList.appendChild(div);
    });
}

function showStatus(message, type) {
    const statusDiv = document.getElementById('statusMessage');
    statusDiv.textContent = message;
    statusDiv.className = `status-message ${type}`;
    statusDiv.style.display = 'block';
    
    setTimeout(() => {
        statusDiv.style.display = 'none';
    }, 5000);
}

// Initialize on page load
initSocket();

