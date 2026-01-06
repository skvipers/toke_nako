const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    },
    maxHttpBufferSize: 1e8, // 100MB
    pingTimeout: 60000,
    pingInterval: 25000
});

const PORT = process.env.PORT || 3000;

// Set proper MIME types
const expressStatic = express.static(__dirname, {
    setHeaders: (res, filePath) => {
        const ext = path.extname(filePath).toLowerCase();
        const mimeTypes = {
            '.html': 'text/html',
            '.css': 'text/css',
            '.js': 'application/javascript',
            '.json': 'application/json',
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon'
        };
        if (mimeTypes[ext]) {
            res.setHeader('Content-Type', mimeTypes[ext]);
        }
    }
});

// Serve static files
app.use(expressStatic);

// Fallback to index.html for root path
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// Game rooms storage
const rooms = new Map(); // roomId -> { players: [], gameState: {}, host: socketId }

// Helper functions
function generateRoomId() {
    return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function getRoomByPlayer(socketId) {
    // First try by socketId
    for (const [roomId, room] of rooms.entries()) {
        if (room.players.some(p => p.socketId === socketId)) {
            return { roomId, room };
        }
    }
    // Then try by playerId from socket data
    if (socketId && socketId.data && socketId.data.roomId) {
        const room = rooms.get(socketId.data.roomId);
        if (room) return { roomId: socketId.data.roomId, room };
    }
    return null;
}

function getRoomBySocket(socket) {
    if (socket.data && socket.data.roomId) {
        const room = rooms.get(socket.data.roomId);
        if (room) return { roomId: socket.data.roomId, room };
    }
    return getRoomByPlayer(socket.id);
}

function broadcastToRoom(roomId, event, data) {
    const room = rooms.get(roomId);
    if (room) {
        room.players.forEach(player => {
            if (player.socketId) {
                io.to(player.socketId).emit(event, data);
            }
        });
    }
}

// Helper to create clean room data (without socket references)
function getCleanRoomData(room) {
    return {
        id: room.id,
        players: room.players.map(p => ({
            id: p.id,
            name: p.name,
            color: p.color
            // Don't include socketId
        })),
        host: room.host,
        status: room.status
    };
}

// Socket.io connection handling
io.on('connection', (socket) => {
    console.log(`Player connected: ${socket.id}`);

    // Create new room
    socket.on('createRoom', (playerName) => {
        const roomId = generateRoomId();
        const playerId = socket.id + '_' + Date.now(); // Unique player ID
        const room = {
            id: roomId,
            players: [{ id: playerId, socketId: socket.id, name: playerName || 'Player 1', color: 'white' }],
            gameState: null,
            host: playerId,
            status: 'waiting' // waiting, playing, finished
        };
        
        rooms.set(roomId, room);
        socket.join(roomId);
        socket.data.playerId = playerId;
        socket.data.roomId = roomId;
        
        socket.emit('roomCreated', { roomId, room: getCleanRoomData(room), playerId });
        console.log(`Room created: ${roomId} by ${playerId}`);
    });

    // Join existing room
    socket.on('joinRoom', ({ roomId, playerName, playerId }) => {
        console.log(`joinRoom: roomId=${roomId}, playerId=${playerId}, socketId=${socket.id}`);
        const room = rooms.get(roomId);
        
        if (!room) {
            console.log(`Room ${roomId} not found`);
            socket.emit('error', { message: 'Room not found' });
            return;
        }
        
        console.log(`Room found. Players:`, room.players.map(p => ({ id: p.id, socketId: p.socketId, name: p.name })));
        
        // Check if reconnecting with playerId (FIRST - before checking if room is full)
        if (playerId) {
            const existingPlayer = room.players.find(p => p.id === playerId);
            if (existingPlayer) {
                console.log(`Found existing player by playerId: ${playerId}, updating socketId from ${existingPlayer.socketId} to ${socket.id}`);
                existingPlayer.socketId = socket.id; // Update socket ID
                socket.join(roomId);
                socket.data.playerId = playerId;
                socket.data.roomId = roomId;
                socket.emit('roomJoined', { room: getCleanRoomData(room), gameState: room.gameState, playerId });
                console.log(`Player ${playerId} reconnected to room ${roomId}`);
                return;
            } else {
                console.log(`PlayerId ${playerId} not found in room players. Available IDs:`, room.players.map(p => p.id));
                // Continue to check by socketId - might be reconnection with different playerId
            }
        }
        
        // Check if already in room by socket (even if playerId didn't match)
        const existingBySocket = room.players.find(p => p.socketId === socket.id);
        if (existingBySocket) {
            console.log(`Found existing player by socketId: ${socket.id}, playerId: ${existingBySocket.id}`);
            socket.join(roomId);
            socket.data.playerId = existingBySocket.id;
            socket.data.roomId = roomId;
            socket.emit('roomJoined', { room: getCleanRoomData(room), gameState: room.gameState, playerId: existingBySocket.id });
            console.log(`Player ${existingBySocket.id} already in room, reconnected by socketId`);
            return;
        }
        
        // Check if room is full (only for NEW players, not reconnections)
        const activePlayers = room.players.filter(p => p.socketId !== null);
        console.log(`Active players: ${activePlayers.length}, Total players: ${room.players.length}`);
        
        if (activePlayers.length >= 2) {
            // Room is full - but check if any player has null socketId (disconnected)
            const disconnectedPlayers = room.players.filter(p => p.socketId === null);
            if (disconnectedPlayers.length > 0 && playerId) {
                // Try to reconnect disconnected player
                const disconnectedPlayer = disconnectedPlayers.find(p => p.id === playerId);
                if (disconnectedPlayer) {
                    console.log(`✅ Reconnecting disconnected player ${playerId}`);
                    disconnectedPlayer.socketId = socket.id;
                    socket.join(roomId);
                    socket.data.playerId = playerId;
                    socket.data.roomId = roomId;
                    socket.emit('roomJoined', { room: getCleanRoomData(room), gameState: room.gameState, playerId });
                    return;
                }
            }
            // Room is full - this is a new player trying to join
            console.log(`❌ Room is full. Cannot add new player.`);
            socket.emit('error', { message: 'Room is full' });
            return;
        }
        
        if (room.status !== 'waiting') {
            // Game already started - send current game state
            socket.join(roomId);
            socket.data.playerId = null; // Will be set if player reconnects
            socket.emit('roomJoined', { room: getCleanRoomData(room), gameState: room.gameState });
            console.log(`Player tried to join started game in room ${roomId}, sent current state`);
            return;
        }
        
        // Add second player
        const newPlayerId = socket.id + '_' + Date.now();
        const newPlayer = {
            id: newPlayerId,
            socketId: socket.id,
            name: playerName || 'Player 2',
            color: 'black'
        };
        room.players.push(newPlayer);
        socket.join(roomId);
        socket.data.playerId = newPlayerId;
        socket.data.roomId = roomId;
        
        // Send playerId to the new player so they can save it
        socket.emit('playerJoined', { room: getCleanRoomData(room), player: newPlayer, playerId: newPlayerId });
        
        // Notify other player
        const otherPlayer = room.players.find(p => p.id !== newPlayerId);
        if (otherPlayer && otherPlayer.socketId) {
            io.to(otherPlayer.socketId).emit('playerJoined', { room: getCleanRoomData(room), player: newPlayer });
        }
        
        console.log(`Player ${newPlayerId} joined room ${roomId}`);
    });

    // Leave room
    socket.on('leaveRoom', () => {
        const found = getRoomByPlayer(socket.id);
        if (found) {
            const { roomId, room } = found;
            room.players = room.players.filter(p => p.id !== socket.id);
            
            if (room.players.length === 0) {
                // Delete empty room
                rooms.delete(roomId);
                console.log(`Room ${roomId} deleted (empty)`);
            } else {
                // Notify remaining player
                broadcastToRoom(roomId, 'playerLeft', { room: getCleanRoomData(room) });
                console.log(`Player ${socket.id} left room ${roomId}`);
            }
        }
    });

    // Start game
    socket.on('startGame', () => {
        const found = getRoomBySocket(socket);
        if (found) {
            const { roomId, room } = found;
            const player = room.players.find(p => p.socketId === socket.id || p.id === socket.data?.playerId);
            
            if (!player || player.id !== room.host) {
                socket.emit('error', { message: 'Only host can start the game' });
                return;
            }
            
            if (room.players.length < 2) {
                socket.emit('error', { message: 'Need 2 players to start' });
                return;
            }
            
            room.status = 'playing';
            const initialBoard = initializeBoard();
            room.gameState = {
                board: initialBoard,
                currentPlayer: 'white',
                gameOver: false
            };
            
            console.log(`Game started in room ${roomId}`);
            console.log('Initial board:', JSON.stringify(initialBoard));
            console.log('Room players:', room.players.map(p => ({ id: p.id, socketId: p.socketId, color: p.color })));
            
            // Send to all players in room
            room.players.forEach(player => {
                if (player.socketId) {
                    console.log(`Sending gameStarted to player ${player.id} (socket: ${player.socketId})`);
                    io.to(player.socketId).emit('gameStarted', { room: getCleanRoomData(room), gameState: room.gameState });
                }
            });
        }
    });

    // Make move
    socket.on('makeMove', ({ from, to }) => {
        const found = getRoomBySocket(socket);
        if (found) {
            const { roomId, room } = found;
            
            if (room.status !== 'playing') {
                socket.emit('error', { message: 'Game not started' });
                return;
            }
            
            // Find player by socketId or playerId
            const player = room.players.find(p => p.socketId === socket.id || p.id === socket.data?.playerId);
            if (!player) {
                socket.emit('error', { message: 'Player not in room' });
                return;
            }
            
            // Check if it's player's turn
            if (room.gameState.currentPlayer !== player.color) {
                socket.emit('error', { message: 'Not your turn' });
                return;
            }
            
            // Validate move
            const [fromRow, fromCol] = from;
            const [toRow, toCol] = to;
            
            if (!room.gameState.board[fromRow] || !room.gameState.board[fromRow][fromCol]) {
                socket.emit('error', { message: 'Invalid move: no piece at source' });
                return;
            }
            
            const piece = room.gameState.board[fromRow][fromCol];
            if (piece.color !== player.color) {
                socket.emit('error', { message: 'Invalid move: not your piece' });
                return;
            }
            
            // Apply move to board
            room.gameState.board[toRow][toCol] = piece;
            room.gameState.board[fromRow][fromCol] = null;
            
            const moveResult = {
                from,
                to,
                player: player.color,
                playerId: player.id
            };
            
            // Update current player
            room.gameState.currentPlayer = player.color === 'white' ? 'black' : 'white';
            
            // Broadcast move to all players in room
            broadcastToRoom(roomId, 'moveMade', { move: moveResult, gameState: room.gameState });
            console.log(`Move made in room ${roomId}: ${player.color} ${from} -> ${to}`);
        }
    });

    // Get room list
    socket.on('getRoomList', () => {
        const roomList = Array.from(rooms.values())
            .filter(room => room.status === 'waiting' && room.players.length < 2)
            .map(room => ({
                id: room.id,
                players: room.players.length,
                maxPlayers: 2,
                host: room.players[0]?.name || 'Unknown'
            }));
        
        socket.emit('roomList', roomList);
    });
    
    // Get room state (for reconnection)
    socket.on('getRoomState', ({ roomId, playerId }) => {
        const room = rooms.get(roomId);
        if (!room) {
            socket.emit('error', { message: 'Room not found' });
            return;
        }
        
        // Check if player is in room
        const player = room.players.find(p => p.id === playerId);
        if (player) {
            // Update socket ID for reconnection
            player.socketId = socket.id;
            socket.join(roomId);
            socket.data.playerId = playerId;
            socket.data.roomId = roomId;
            socket.emit('roomState', { room: getCleanRoomData(room), gameState: room.gameState, playerId });
            console.log(`Player ${playerId} reconnected via getRoomState`);
        } else {
            socket.emit('error', { message: 'Player not found in room' });
        }
    });
    
    // Game ended
    socket.on('gameEnded', ({ roomId, winner }) => {
        const found = getRoomBySocket(socket);
        if (found) {
            const { room } = found;
            if (room.gameState) {
                room.gameState.gameOver = true;
                room.gameState.winner = winner;
            }
            if (!room.rematchRequests) {
                room.rematchRequests = new Set();
            }
            console.log(`Game ended in room ${roomId}, winner: ${winner}`);
        }
    });
    
    // Request rematch
    socket.on('requestRematch', ({ roomId }) => {
        const found = getRoomBySocket(socket);
        if (found) {
            const { room } = found;
            const player = room.players.find(p => p.socketId === socket.id || p.id === socket.data?.playerId);
            if (player) {
                if (!room.rematchRequests) {
                    room.rematchRequests = new Set();
                }
                room.rematchRequests.add(player.id);
                console.log(`Player ${player.id} requested rematch in room ${roomId}. Total requests: ${room.rematchRequests.size}`);
                
                // Check if both players requested rematch
                if (room.rematchRequests.size >= 2) {
                    // Start new game
                    room.status = 'playing';
                    room.gameState = {
                        board: initializeBoard(),
                        currentPlayer: 'white',
                        gameOver: false
                    };
                    room.rematchRequests.clear();
                    
                    broadcastToRoom(roomId, 'rematchStarted', { room: getCleanRoomData(room), gameState: room.gameState });
                    console.log(`Rematch started in room ${roomId}`);
                } else {
                    // Notify other player
                    broadcastToRoom(roomId, 'rematchRequested', { playerId: player.id });
                }
            }
        }
    });
    
    // Decline rematch
    socket.on('declineRematch', ({ roomId }) => {
        const found = getRoomBySocket(socket);
        if (found) {
            const { room } = found;
            broadcastToRoom(roomId, 'rematchDeclined', {});
            // Close room after a delay
            setTimeout(() => {
                rooms.delete(roomId);
                console.log(`Room ${roomId} closed after rematch decline`);
            }, 1000);
        }
    });

    // Disconnect handling
    socket.on('disconnect', () => {
        console.log(`Player disconnected: ${socket.id}`);
        const found = getRoomBySocket(socket);
        if (found) {
            const { roomId, room } = found;
            // Don't remove player, just mark as disconnected (keep for reconnection)
            const player = room.players.find(p => p.socketId === socket.id);
            if (player) {
                console.log(`Marking player ${player.id} as disconnected (socketId set to null)`);
                player.socketId = null; // Mark as disconnected
                
                // Only notify if game is waiting (not started) - during game, players can reconnect
                // Add delay to allow reconnection
                if (room.status === 'waiting') {
                    setTimeout(() => {
                        // Check if player still disconnected
                        const stillDisconnected = room.players.find(p => p.id === player.id && p.socketId === null);
                        const activePlayers = room.players.filter(p => p.socketId !== null);
                        if (stillDisconnected && activePlayers.length > 0 && room.status === 'waiting') {
                            broadcastToRoom(roomId, 'playerLeft', { room: getCleanRoomData(room) });
                            console.log(`Player ${player.id} left room ${roomId} (still disconnected after delay)`);
                        }
                    }, 3000); // 3 second delay to allow reconnection
                }
            }
            
            // Only delete room if all players disconnected and game not started
            const activePlayers = room.players.filter(p => p.socketId !== null);
            console.log(`After disconnect: active players: ${activePlayers.length}, room status: ${room.status}`);
            
            if (activePlayers.length === 0 && room.status === 'waiting') {
                // Only delete waiting rooms with no active players
                setTimeout(() => {
                    const stillNoActivePlayers = room.players.filter(p => p.socketId !== null);
                    if (stillNoActivePlayers.length === 0 && room.status === 'waiting') {
                        rooms.delete(roomId);
                        console.log(`Room ${roomId} deleted (all players disconnected, game not started)`);
                    }
                }, 5000); // 5 second delay before deleting room
            } else {
                // Don't delete room if game is started or has active players
                console.log(`Room ${roomId} kept (game started or has active players)`);
            }
        }
    });
});

// Initialize board with pieces (same as client)
function initializeBoard() {
    const board = Array(8).fill(null).map(() => Array(8).fill(null));
    
    // Place white pieces (bottom)
    // Main pieces in first row (row 0), skip corners
    for (let col = 1; col < 7; col++) {
        board[0][col] = { type: 'main', color: 'white' };
    }
    // Blockers in second row (row 1)
    for (let col = 1; col < 7; col++) {
        board[1][col] = { type: 'blocker', color: 'black' }; // Opposite color
    }
    
    // Place black pieces (top)
    // Main pieces in first row (row 7), skip corners
    for (let col = 1; col < 7; col++) {
        board[7][col] = { type: 'main', color: 'black' };
    }
    // Blockers in second row (row 6)
    for (let col = 1; col < 7; col++) {
        board[6][col] = { type: 'blocker', color: 'white' }; // Opposite color
    }
    
    return board;
}

// Start server
server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});

