// Game constants
const BOARD_SIZE = 8;
const WHITE = 'white';
const BLACK = 'black';
const MAIN = 'main';
const BLOCKER = 'blocker';

// Game state
let board = [];
let currentPlayer = WHITE;
let selectedCell = null;
let botEnabled = false;
let botDifficulty = 'medium';
let gameOver = false;
let moveNumber = 0;
let learningEnabled = false;
let pendingBotMoveForRating = null; // Store last bot move data for rating

// Multiplayer state
let socket = null;
let isMultiplayer = false;
let myPlayerColor = null;
let roomId = null;
let myPlayerId = null;

// Learning system - stores learned patterns
let learnedMoves = new Map(); // Key: position signature, Value: array of successful moves
let gameHistory = []; // Store moves for learning

// Logging functions
function logMove(player, from, to, piece, reason = '') {
    moveNumber++;
    const pieceType = piece.type === MAIN ? 'MAIN' : 'BLOCKER';
    const pieceColor = piece.color === WHITE ? 'WHITE' : 'BLACK';
    const fromPos = `[${from[0]},${from[1]}]`;
    const toPos = `[${to[0]},${to[1]}]`;
    
    console.log(`\n=== ХОД ${moveNumber} ===`);
    console.log(`Игрок: ${player === WHITE ? 'БЕЛЫЙ' : 'ЧЕРНЫЙ (БОТ)'}`);
    console.log(`Фишка: ${pieceType} ${pieceColor}`);
    console.log(`Ход: ${fromPos} → ${toPos}`);
    if (reason) {
        console.log(`Причина: ${reason}`);
    }
}

function logBotAnalysis(moves, selectedMove, difficulty) {
    console.log(`\n--- АНАЛИЗ БОТА (${difficulty.toUpperCase()}) ---`);
    console.log(`Всего доступных ходов: ${moves.length}`);
    
    const mainMoves = moves.filter(m => m.piece.type === MAIN);
    const blockerMoves = moves.filter(m => m.piece.type === BLOCKER);
    console.log(`Основных фишек: ${mainMoves.length}, Блокеров: ${blockerMoves.length}`);
    
    // Check for problematic moves
    const finishedPieceMoves = mainMoves.filter(m => m.from[0] === 0);
    const startPieceMoves = mainMoves.filter(m => m.from[0] === 7);
    console.log(`⚠️  Ходы фишками на финише: ${finishedPieceMoves.length}`);
    console.log(`✅ Ходы фишками со старта: ${startPieceMoves.length}`);
    
    if (moves.length > 0) {
        // Sort to show best moves
        const sorted = [...moves].sort((a, b) => {
            if (a.piece.type !== b.piece.type) {
                return a.piece.type === MAIN ? -1 : 1;
            }
            return b.score - a.score;
        });
        
        console.log(`\nТОП-10 ходов по оценке:`);
        sorted.slice(0, 10).forEach((move, idx) => {
            const type = move.piece.type === MAIN ? 'MAIN' : 'BLOCKER';
            const from = `[${move.from[0]},${move.from[1]}]`;
            const to = `[${move.to[0]},${move.to[1]}]`;
            const selected = move === selectedMove ? ' ← ВЫБРАН' : '';
            const warning = move.from[0] === 0 && move.piece.type === MAIN ? ' ⚠️ ФИНИШ!' : '';
            const good = move.from[0] === 7 && move.piece.type === MAIN ? ' ✅ СТАРТ!' : '';
            console.log(`  ${idx + 1}. ${type} ${from}→${to} | Оценка: ${move.score.toFixed(0)}${warning}${good}${selected}`);
            if (move.positionScore !== undefined) {
                console.log(`     Позиция: ${move.positionScore.toFixed(0)}, Итого: ${move.totalScore.toFixed(0)}`);
            }
        });
    }
    
    if (selectedMove) {
        console.log(`\nВЫБРАННЫЙ ХОД:`);
        console.log(`  От: [${selectedMove.from[0]},${selectedMove.from[1]}]`);
        console.log(`  К: [${selectedMove.to[0]},${selectedMove.to[1]}]`);
        console.log(`  Тип: ${selectedMove.piece.type === MAIN ? 'MAIN' : 'BLOCKER'}`);
        console.log(`  Оценка: ${selectedMove.score.toFixed(0)}`);
        if (selectedMove.positionScore !== undefined) {
            console.log(`  Позиция после хода: ${selectedMove.positionScore.toFixed(0)}`);
            console.log(`  Итоговая оценка: ${selectedMove.totalScore.toFixed(0)}`);
        }
    }
}

function logPositionEvaluation(player) {
    const positionScore = evaluatePosition(player);
    const goalRow = player === BLACK ? 0 : 7;
    let onGoal = 0;
    let mainPieces = [];
    
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const piece = board[row][col];
            if (piece && piece.type === MAIN && piece.color === player) {
                mainPieces.push({row, col, distance: Math.abs(row - goalRow)});
                if (row === goalRow) onGoal++;
            }
        }
    }
    
    console.log(`\nОЦЕНКА ПОЗИЦИИ ${player === WHITE ? 'БЕЛОГО' : 'ЧЕРНОГО'}:`);
    console.log(`  Общая оценка: ${positionScore.toFixed(0)}`);
    console.log(`  На финише: ${onGoal}/6`);
    console.log(`  Основные фишки:`);
    mainPieces.forEach(p => {
        console.log(`    [${p.row},${p.col}] - расстояние до цели: ${p.distance}`);
    });
}

// Create position signature for learning
function getPositionSignature(player) {
    // Create a simplified signature of the board state
    let signature = `${player}:`;
    const mainPieces = [];
    const blockers = [];
    
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const piece = board[row][col];
            if (piece) {
                if (piece.type === MAIN && piece.color === player) {
                    mainPieces.push(`${row},${col}`);
                } else if (piece.type === BLOCKER && piece.color === player) {
                    blockers.push(`${row},${col}`);
                }
            }
        }
    }
    
    // Sort for consistent signatures
    mainPieces.sort();
    blockers.sort();
    
    signature += `M[${mainPieces.join('|')}]B[${blockers.join('|')}]`;
    return signature;
}

// Learn from move - ONLY bot's moves (BLACK)
function learnFromMove(player, from, to, positionBefore, positionAfter, gameResult = null) {
    if (!learningEnabled) return;
    
    // CRITICAL: Bot only learns from its own moves (BLACK), not from opponent's moves!
    if (player !== BLACK) {
        return; // Don't learn from white player's moves
    }
    
    const signature = getPositionSignature(BLACK);
    
    // Get piece type from board (before move)
    const piece = board[from[0]][from[1]];
    if (!piece) return; // Safety check
    
    // Include piece type in move key - same move with different piece types are different!
    const pieceTypeStr = piece.type === MAIN ? 'MAIN' : 'BLOCKER';
    const moveKey = `${pieceTypeStr}-${from[0]},${from[1]}-${to[0]},${to[1]}`;
    
    // Calculate move quality - AMPLIFY the signal!
    // positionBefore/After are for BLACK's position
    let improvement = positionAfter - positionBefore;
    
    // Amplify improvements to make learning more effective
    if (Math.abs(improvement) > 100) {
        improvement *= 1.5; // Amplify significant changes
    }
    
    // If game ended, adjust based on result - MUCH STRONGER SIGNAL
    if (gameResult !== null) {
        if (gameResult === BLACK) {
            // Bot won - this was a VERY good move
            improvement += 2000; // Increased from 1000
        } else if (gameResult === WHITE) {
            // Bot lost - this was a VERY bad move
            improvement -= 2000; // Increased from 1000
        }
    }
    
    // Bonus for moves that lead to finishing pieces
    const goalRow = 0; // For black
    const pieceAtDestination = board[to[0]][to[1]];
    if (pieceAtDestination && pieceAtDestination.type === MAIN && to[0] === goalRow && from[0] !== goalRow) {
        improvement += 500; // Bonus for finishing a piece
    }
    
    if (!learnedMoves.has(signature)) {
        learnedMoves.set(signature, []);
    }
    
    const moves = learnedMoves.get(signature);
    const existingMove = moves.find(m => m.move === moveKey);
    
    if (existingMove) {
        // Update existing move - weighted average (recent moves matter more)
        existingMove.count++;
        existingMove.totalImprovement += improvement;
        existingMove.avgImprovement = existingMove.totalImprovement / existingMove.count;
        existingMove.lastImprovement = improvement; // Remember last result
    } else {
        // New move
        moves.push({
            move: moveKey,
            pieceType: piece.type, // Store piece type
            from: from,
            to: to,
            count: 1,
            totalImprovement: improvement,
            avgImprovement: improvement,
            lastImprovement: improvement
        });
    }
    
    // Limit moves per position
    if (moves.length > 30) {
        moves.sort((a, b) => b.avgImprovement - a.avgImprovement);
        moves.splice(30);
    }
    
    saveLearnedMoves();
}

// Apply manual rating to bot's move
function applyManualRating(rating) {
    if (!learningEnabled || !pendingBotMoveForRating) return;
    
    const { from, to, pieceType, positionSignature } = pendingBotMoveForRating;
    
    if (!learnedMoves.has(positionSignature)) {
        learnedMoves.set(positionSignature, []);
    }
    
    const moves = learnedMoves.get(positionSignature);
    const pieceTypeStr = pieceType === MAIN ? 'MAIN' : 'BLOCKER';
    const moveKey = `${pieceTypeStr}-${from[0]},${from[1]}-${to[0]},${to[1]}`;
    const move = moves.find(m => m.move === moveKey);
    
    // Strong manual rating signal
    const manualRatingValue = rating === 'good' ? 1500 : -1500; // Very strong signal
    
    if (move) {
        const oldAvg = move.avgImprovement;
        move.totalImprovement += manualRatingValue;
        move.count++;
        move.avgImprovement = move.totalImprovement / move.count;
        move.lastImprovement += manualRatingValue;
        
        console.log(`👤 РУЧНАЯ ОЦЕНКА: ${rating === 'good' ? 'ХОРОШИЙ' : 'ПЛОХОЙ'} ход бота ${pieceTypeStr} [${from[0]},${from[1]}]→[${to[0]},${to[1]}]`);
        console.log(`   Оценка: ${oldAvg.toFixed(0)} → ${move.avgImprovement.toFixed(0)} (${rating === 'good' ? '+' : ''}${manualRatingValue})`);
    } else {
        // Create new move entry
        moves.push({
            move: moveKey,
            pieceType: pieceType,
            from: from,
            to: to,
            count: 1,
            totalImprovement: manualRatingValue,
            avgImprovement: manualRatingValue,
            lastImprovement: manualRatingValue
        });
        
        console.log(`👤 РУЧНАЯ ОЦЕНКА: ${rating === 'good' ? 'ХОРОШИЙ' : 'ПЛОХОЙ'} ход бота ${pieceTypeStr} [${from[0]},${from[1]}]→[${to[0]},${to[1]}] (новый ход)`);
        console.log(`   Начальная оценка: ${manualRatingValue}`);
    }
    
    // Limit moves per position
    if (moves.length > 30) {
        moves.sort((a, b) => b.avgImprovement - a.avgImprovement);
        moves.splice(30);
    }
    
    saveLearnedMoves();
    pendingBotMoveForRating = null; // Clear pending move
}

// Show rating overlay
function showRatingOverlay() {
    const overlay = document.getElementById('ratingOverlay');
    const chessboard = document.getElementById('chessboard');
    overlay.classList.remove('hidden');
    chessboard.classList.add('blurred');
}

// Hide rating overlay
function hideRatingOverlay() {
    const overlay = document.getElementById('ratingOverlay');
    const chessboard = document.getElementById('chessboard');
    overlay.classList.add('hidden');
    chessboard.classList.remove('blurred');
}

// Immediately penalize bot's last move if it allowed opponent to improve
function immediatelyPenalizeBotMove(positionChange) {
    if (!learningEnabled || gameHistory.length === 0) return;
    
    // Find last bot move
    let lastBotMove = null;
    for (let i = gameHistory.length - 1; i >= 0; i--) {
        if (gameHistory[i].player === BLACK) {
            lastBotMove = gameHistory[i];
            break;
        }
    }
    
    if (!lastBotMove) return;
    
    // Find the learned move and update it immediately
    const signature = lastBotMove.positionSignature || getPositionSignature(BLACK);
    if (!learnedMoves.has(signature)) return;
    
    const moves = learnedMoves.get(signature);
    const pieceTypeStr = lastBotMove.pieceType === MAIN ? 'MAIN' : 'BLOCKER';
    const moveKey = `${pieceTypeStr}-${lastBotMove.from[0]},${lastBotMove.from[1]}-${lastBotMove.to[0]},${lastBotMove.to[1]}`;
    const move = moves.find(m => m.move === moveKey);
    
    if (move) {
        const oldAvg = move.avgImprovement;
        // Immediate penalty - convert position loss to negative improvement
        // Stronger penalty for bigger losses
        const immediatePenalty = positionChange * 0.8; // 80% of position loss becomes penalty
        move.totalImprovement += immediatePenalty;
        move.count++; // Count this as another learning instance
        move.avgImprovement = move.totalImprovement / move.count;
        move.lastImprovement += immediatePenalty;
        
        console.log(`⚡ НЕМЕДЛЕННОЕ ОБУЧЕНИЕ: ход бота ${pieceTypeStr} [${lastBotMove.from[0]},${lastBotMove.from[1]}]→[${lastBotMove.to[0]},${lastBotMove.to[1]}]`);
        console.log(`   Позиция ухудшилась на ${Math.abs(positionChange).toFixed(0)}`);
        console.log(`   Оценка: ${oldAvg.toFixed(0)} → ${move.avgImprovement.toFixed(0)} (штраф: ${immediatePenalty.toFixed(0)})`);
        saveLearnedMoves();
    }
}

// Learn from game result - ONLY update bot's (BLACK) moves
function learnFromGameResult(winner) {
    if (!learningEnabled || gameHistory.length === 0) return;
    
    console.log(`\n🧠═══════════════════════════════════════🧠`);
    console.log(`🧠 ОБУЧЕНИЕ НА РЕЗУЛЬТАТЕ ИГРЫ`);
    console.log(`🧠 Победитель: ${winner === WHITE ? 'БЕЛЫЙ' : 'ЧЕРНЫЙ (БОТ)'}`);
    
    // Filter only bot's moves
    const botMoves = gameHistory.filter(m => m.player === BLACK);
    console.log(`🧠 Всего ходов бота в игре: ${botMoves.length}`);
    
    if (botMoves.length === 0) {
        console.log(`🧠 Нет ходов бота для обучения`);
        gameHistory = [];
        return;
    }
    
    let updatedMoves = 0;
    
    // Go through bot's moves and update quality based on game result
    botMoves.forEach((moveData, idx) => {
        const { pieceType, from, to, positionSignature } = moveData;
        
        // If bot won, its moves were good; if lost, bad
        const wasGoodMove = (winner === BLACK);
        // Weight adjustment by move position - late moves matter more!
        const moveWeight = 1 + (idx / botMoves.length) * 2; // 1.0 to 3.0
        const adjustment = (wasGoodMove ? 1000 : -1000) * moveWeight; // Stronger, weighted adjustment
        
        // Use saved position signature from before the move (not current position!)
        const signature = positionSignature || getPositionSignature(BLACK);
        
        if (!learnedMoves.has(signature)) {
            // Try fuzzy matching if exact signature not found
            let found = false;
            learnedMoves.forEach((moves, storedSig) => {
                if (!found && storedSig.includes(signature.split(':')[1]?.substring(0, 20))) {
                    // Try with this signature
                    const pieceTypeStr = pieceType === MAIN ? 'MAIN' : 'BLOCKER';
                    const moveKey = `${pieceTypeStr}-${from[0]},${from[1]}-${to[0]},${to[1]}`;
                    const move = moves.find(m => m.move === moveKey);
                    if (move) {
                        const oldAvg = move.avgImprovement;
                        move.totalImprovement += adjustment;
                        move.count++;
                        move.avgImprovement = move.totalImprovement / move.count;
                        move.lastImprovement += adjustment;
                        updatedMoves++;
                        found = true;
                        
                        if (idx < 5 || idx === botMoves.length - 1) {
                            console.log(`🧠   Ход бота ${idx + 1}: [${from[0]},${from[1]}]→[${to[0]},${to[1]}] | ${wasGoodMove ? '✅' : '❌'} | ${oldAvg.toFixed(0)} → ${move.avgImprovement.toFixed(0)} (fuzzy match)`);
                        }
                    }
                }
            });
            if (!found && idx < 3) {
                console.log(`🧠   Ход бота ${idx + 1}: [${from[0]},${from[1]}]→[${to[0]},${to[1]}] - позиция не найдена (сигнатура: ${signature.substring(0, 50)}...)`);
            }
        } else {
            const moves = learnedMoves.get(signature);
            
            // Build move key with piece type
            const pieceTypeStr = pieceType === MAIN ? 'MAIN' : 'BLOCKER';
            const moveKey = `${pieceTypeStr}-${from[0]},${from[1]}-${to[0]},${to[1]}`;
            const move = moves.find(m => m.move === moveKey);
            
            if (move) {
                const oldAvg = move.avgImprovement;
                // Adjust based on game result
                move.totalImprovement += adjustment;
                move.count++;
                move.avgImprovement = move.totalImprovement / move.count;
                move.lastImprovement += adjustment;
                updatedMoves++;
                
                if (idx < 5 || idx === botMoves.length - 1) {
                    // Log first few and last moves
                    console.log(`🧠   Ход бота ${idx + 1}: [${from[0]},${from[1]}]→[${to[0]},${to[1]}] | ${wasGoodMove ? '✅' : '❌'} | ${oldAvg.toFixed(0)} → ${move.avgImprovement.toFixed(0)}`);
                }
            } else {
                if (idx < 3) {
                    console.log(`🧠   Ход бота ${idx + 1}: [${from[0]},${from[1]}]→[${to[0]},${to[1]}] - ход не найден в позиции (ключ: ${moveKey})`);
                }
            }
        }
    });
    
    console.log(`🧠 Обновлено ходов бота: ${updatedMoves}`);
    console.log(`🧠 Всего изучено позиций: ${learnedMoves.size}`);
    console.log(`🧠═══════════════════════════════════════🧠\n`);
    
    saveLearnedMoves();
    gameHistory = []; // Clear history
}

// Save learned moves to localStorage
function saveLearnedMoves() {
    try {
        const data = Array.from(learnedMoves.entries()).map(([key, moves]) => ({
            position: key,
            moves: moves
        }));
        localStorage.setItem('botLearnedMoves', JSON.stringify(data));
    } catch (e) {
        console.warn('Не удалось сохранить обучение:', e);
    }
}

// Export learned moves to JSON file
function exportLearnedMoves() {
    try {
        const data = {
            version: '1.0',
            exportDate: new Date().toISOString(),
            totalPositions: learnedMoves.size,
            learnedMoves: Array.from(learnedMoves.entries()).map(([key, moves]) => ({
                position: key,
                moves: moves.map(m => ({
                    move: m.move,
                    pieceType: m.pieceType, // Include piece type
                    from: m.from,
                    to: m.to,
                    count: m.count,
                    totalImprovement: m.totalImprovement,
                    avgImprovement: m.avgImprovement,
                    lastImprovement: m.lastImprovement
                }))
            }))
        };
        
        const jsonStr = JSON.stringify(data, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `bot-learning-${new Date().toISOString().split('T')[0]}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        
        console.log(`✅ Экспортировано ${learnedMoves.size} позиций обучения`);
        showMessage(`Экспортировано ${learnedMoves.size} позиций обучения`, 'success');
    } catch (e) {
        console.error('Ошибка экспорта:', e);
        showMessage('Ошибка экспорта обучения', 'error');
    }
}

// Import learned moves from JSON file
function importLearnedMoves(jsonData) {
    try {
        const data = JSON.parse(jsonData);
        
        if (!data.learnedMoves || !Array.isArray(data.learnedMoves)) {
            throw new Error('Неверный формат файла');
        }
        
        let imported = 0;
        let updated = 0;
        
        data.learnedMoves.forEach(({position, moves}) => {
            if (!learnedMoves.has(position)) {
                learnedMoves.set(position, []);
                imported++;
            } else {
                updated++;
            }
            
            const existingMoves = learnedMoves.get(position);
            moves.forEach(importedMove => {
                // For backward compatibility: if move key doesn't have type, try to extract it
                let moveKey = importedMove.move;
                let pieceType = importedMove.pieceType;
                
                if (!pieceType && moveKey) {
                    if (moveKey.startsWith('MAIN-')) {
                        pieceType = MAIN;
                    } else if (moveKey.startsWith('BLOCKER-')) {
                        pieceType = BLOCKER;
                    }
                }
                
                // If still no type in key, add it
                if (pieceType && !moveKey.includes(pieceType === MAIN ? 'MAIN-' : 'BLOCKER-')) {
                    const pieceTypeStr = pieceType === MAIN ? 'MAIN' : 'BLOCKER';
                    moveKey = `${pieceTypeStr}-${moveKey}`;
                }
                
                const existing = existingMoves.find(m => m.move === moveKey);
                if (existing) {
                    // Merge: combine counts and recalculate average
                    existing.count += importedMove.count;
                    existing.totalImprovement += importedMove.totalImprovement;
                    existing.avgImprovement = existing.totalImprovement / existing.count;
                    if (importedMove.lastImprovement !== undefined) {
                        existing.lastImprovement = importedMove.lastImprovement;
                    }
                } else {
                    // New move
                    existingMoves.push({
                        move: moveKey,
                        pieceType: pieceType || MAIN, // Default to MAIN for backward compatibility
                        from: importedMove.from,
                        to: importedMove.to,
                        count: importedMove.count,
                        totalImprovement: importedMove.totalImprovement,
                        avgImprovement: importedMove.avgImprovement,
                        lastImprovement: importedMove.lastImprovement
                    });
                }
            });
        });
        
        saveLearnedMoves();
        console.log(`✅ Импортировано: ${imported} новых позиций, обновлено: ${updated} существующих`);
        showMessage(`Импортировано: ${imported} новых, обновлено: ${updated} позиций`, 'success');
    } catch (e) {
        console.error('Ошибка импорта:', e);
        showMessage('Ошибка импорта обучения: ' + e.message, 'error');
    }
}

// Load learned moves from localStorage
function loadLearnedMoves() {
    try {
        const data = localStorage.getItem('botLearnedMoves');
        if (data) {
            const parsed = JSON.parse(data);
            learnedMoves.clear();
            parsed.forEach(({position, moves}) => {
                learnedMoves.set(position, moves);
            });
            console.log(`Загружено ${learnedMoves.size} изученных позиций`);
        }
    } catch (e) {
        console.warn('Не удалось загрузить обучение:', e);
    }
}

// Get learned move for current position with fuzzy matching
function getLearnedMove(player) {
    if (!learningEnabled) return null;
    
    const signature = getPositionSignature(player);
    let moves = learnedMoves.get(signature);
    
    // If exact match not found, try fuzzy matching (similar positions)
    if (!moves || moves.length === 0) {
        // Try to find similar positions
        const currentMainPieces = [];
        const currentBlockers = [];
        
        for (let row = 0; row < BOARD_SIZE; row++) {
            for (let col = 0; col < BOARD_SIZE; col++) {
                const piece = board[row][col];
                if (piece) {
                    if (piece.type === MAIN && piece.color === player) {
                        currentMainPieces.push({row, col});
                    } else if (piece.type === BLOCKER && piece.color === player) {
                        currentBlockers.push({row, col});
                    }
                }
            }
        }
        
        // Find positions with similar piece distribution
        let bestMatch = null;
        let bestScore = 0;
        
        learnedMoves.forEach((storedMoves, storedSig) => {
            if (storedSig.startsWith(`${player}:`)) {
                // Calculate similarity (simplified)
                const similarity = 0.7; // Placeholder - could be improved
                if (similarity > bestScore && storedMoves.length > 0) {
                    bestScore = similarity;
                    bestMatch = storedMoves;
                }
            }
        });
        
        if (bestMatch) {
            moves = bestMatch;
        }
    }
    
    if (!moves || moves.length === 0) return null;
    
    // DON'T filter out bad moves - we need to know about them to avoid them!
    // Sort by average improvement and recency
    const sorted = [...moves].sort((a, b) => {
        // Prioritize moves with good average AND recent success
        // Bad moves (negative) should be heavily penalized
        const aScore = a.avgImprovement + (a.lastImprovement > 0 ? 100 : 0);
        const bScore = b.avgImprovement + (b.lastImprovement > 0 ? 100 : 0);
        return bScore - aScore;
    });
    
    // Return top move if it exists (even if negative - we'll penalize it in botMove)
    const topMove = sorted[0];
    if (topMove && topMove.count >= 1) {
        // Ensure pieceType is set (for backward compatibility)
        if (!topMove.pieceType) {
            // Extract from move key if available
            if (topMove.move && topMove.move.startsWith('MAIN-')) {
                topMove.pieceType = MAIN;
            } else if (topMove.move && topMove.move.startsWith('BLOCKER-')) {
                topMove.pieceType = BLOCKER;
            }
        }
        return topMove;
    }
    
    return null;
}

// Initialize game
function initGame(showNotification = false) {
    board = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
    currentPlayer = WHITE;
    selectedCell = null;
    gameOver = false;
    moveNumber = 0;
    gameHistory = [];
    pendingBotMoveForRating = null;
    
    // Disable rate button
    const rateBtn = document.getElementById('rateLastMoveBtn');
    if (rateBtn) rateBtn.disabled = true;
    
    // Hide overlays if shown
    hideGameOverlay();
    hideRatingOverlay();
    
    console.clear();
    console.log('=== НОВАЯ ИГРА ===');
    
    if (learningEnabled) {
        console.log('🧠 Обучение бота ВКЛЮЧЕНО');
    }
    
    // Show new game notification only if requested (not on page load)
    if (showNotification) {
        // Small delay to ensure board is rendered
        setTimeout(() => {
            showNewGameNotification();
        }, 100);
    }
    
    // Place white pieces (bottom)
    // Main pieces in first row (row 0), skip corners
    for (let col = 1; col < 7; col++) {
        board[0][col] = { type: MAIN, color: WHITE };
    }
    // Blockers in second row (row 1)
    for (let col = 1; col < 7; col++) {
        board[1][col] = { type: BLOCKER, color: BLACK }; // Opposite color
    }
    
    // Place black pieces (top)
    // Main pieces in first row (row 7), skip corners
    for (let col = 1; col < 7; col++) {
        board[7][col] = { type: MAIN, color: BLACK };
    }
    // Blockers in second row (row 6)
    for (let col = 1; col < 7; col++) {
        board[6][col] = { type: BLOCKER, color: WHITE }; // Opposite color
    }
    
    renderBoard();
    updateUI();
}

// Render board
function renderBoard() {
    const chessboard = document.getElementById('chessboard');
    const wrapper = chessboard.parentElement; // Get wrapper element
    
    // Clear existing coordinate labels
    const existingLabels = wrapper.querySelectorAll('.coord-label');
    existingLabels.forEach(label => label.remove());
    
    chessboard.innerHTML = '';
    
    // Add coordinate labels
    const letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const numbers = ['8', '7', '6', '5', '4', '3', '2', '1'];
    // Get actual board size (for responsive design)
    // Use width only to ensure square cells
    const boardWidth = chessboard.offsetWidth || 600;
    const boardHeight = chessboard.offsetHeight || boardWidth; // Ensure square
    const cellSize = boardWidth / 8;
    const padding = wrapper.offsetWidth > 0 ? (wrapper.offsetWidth - boardWidth) / 2 : 25;
    
    // Top letters
    for (let col = 0; col < BOARD_SIZE; col++) {
        const label = document.createElement('div');
        label.className = 'coord-label letter top';
        label.textContent = letters[col];
        label.style.left = `${padding + col * cellSize}px`;
        label.style.width = `${cellSize}px`;
        wrapper.appendChild(label);
    }
    
    // Bottom letters
    for (let col = 0; col < BOARD_SIZE; col++) {
        const label = document.createElement('div');
        label.className = 'coord-label letter bottom';
        label.textContent = letters[col];
        label.style.left = `${padding + col * cellSize}px`;
        label.style.width = `${cellSize}px`;
        wrapper.appendChild(label);
    }
    
    // Left numbers
    for (let row = 0; row < BOARD_SIZE; row++) {
        const label = document.createElement('div');
        label.className = 'coord-label number left';
        label.textContent = numbers[row];
        label.style.top = `${padding + row * cellSize}px`;
        label.style.height = `${cellSize}px`;
        wrapper.appendChild(label);
    }
    
    // Right numbers
    for (let row = 0; row < BOARD_SIZE; row++) {
        const label = document.createElement('div');
        label.className = 'coord-label number right';
        label.textContent = numbers[row];
        label.style.top = `${padding + row * cellSize}px`;
        label.style.height = `${cellSize}px`;
        wrapper.appendChild(label);
    }
    
    // Render cells
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const cell = document.createElement('div');
            cell.className = 'cell';
            cell.classList.add((row + col) % 2 === 0 ? 'light' : 'dark');
            cell.dataset.row = row;
            cell.dataset.col = col;
            
            const piece = board[row][col];
            if (piece) {
                const pieceDiv = document.createElement('div');
                pieceDiv.className = 'piece';
                pieceDiv.classList.add(piece.color);
                pieceDiv.classList.add(piece.type);
                
                // Display symbol based on type
                if (piece.type === MAIN) {
                    pieceDiv.textContent = piece.color === WHITE ? '●' : '●';
                } else {
                    pieceDiv.textContent = '◐';
                }
                
                cell.appendChild(pieceDiv);
            }
            
            cell.addEventListener('click', () => handleCellClick(row, col));
            chessboard.appendChild(cell);
        }
    }
}

// Handle cell click
function handleCellClick(row, col) {
    if (gameOver) return;
    
    // Bot's turn
    if (botEnabled && currentPlayer === BLACK) return;
    
    // Multiplayer: Check if it's my turn
    if (isMultiplayer) {
        if (currentPlayer !== myPlayerColor) {
            showMessage('Не ваш ход!', 'warning');
            return;
        }
    }
    
    const piece = board[row][col];
    
    // If cell is selected, try to move
    if (selectedCell) {
        const [selRow, selCol] = selectedCell;
        const selectedPiece = board[selRow][selCol];
        
        // Check if it's current player's turn
        const canMove = canPlayerMovePiece(selectedPiece);
        if (!canMove) {
            selectedCell = null;
            renderBoard();
            return;
        }
        
        // Try to move
        if (isValidMove(selRow, selCol, row, col)) {
            // Multiplayer: Send move to server and wait for confirmation
            if (isMultiplayer && socket) {
                socket.emit('makeMove', { from: [selRow, selCol], to: [row, col] });
                selectedCell = null;
                renderBoard();
                return; // Wait for server confirmation
            }
            
            // Single player: Apply move immediately
            // Record move for learning
            if (learningEnabled) {
                const positionBefore = evaluatePosition(currentPlayer);
                movePiece(selRow, selCol, row, col);
                const positionAfter = evaluatePosition(currentPlayer);
                
                // Store in history
                gameHistory.push({
                    player: currentPlayer,
                    pieceType: selectedPiece.type, // Store piece type
                    from: [selRow, selCol],
                    to: [row, col],
                    positionBefore: positionBefore,
                    positionAfter: positionAfter,
                    positionSignature: getPositionSignature(currentPlayer) // Save signature for immediate learning
                });
                
                // Learn from move
                learnFromMove(currentPlayer, [selRow, selCol], [row, col], positionBefore, positionAfter);
            } else {
                movePiece(selRow, selCol, row, col);
            }
            
            logMove(currentPlayer, [selRow, selCol], [row, col], selectedPiece);
            logPositionEvaluation(currentPlayer);
            selectedCell = null;
            
            // IMMEDIATE LEARNING: If white just moved, evaluate bot's previous move
            if (learningEnabled && currentPlayer === WHITE && botEnabled) {
                // Find last bot move
                let lastBotMove = null;
                for (let i = gameHistory.length - 1; i >= 0; i--) {
                    if (gameHistory[i].player === BLACK) {
                        lastBotMove = gameHistory[i];
                        break;
                    }
                }
                
                if (lastBotMove) {
                    // Evaluate bot's position after white's move
                    const botPositionAfterWhiteMove = evaluatePosition(BLACK);
                    const botPositionBeforeWhiteMove = lastBotMove.positionAfter;
                    
                    // If bot's position got worse, its previous move was bad!
                    const positionChange = botPositionAfterWhiteMove - botPositionBeforeWhiteMove;
                    if (positionChange < -30) { // Even small worsening is bad
                        immediatelyPenalizeBotMove(positionChange);
                    }
                }
            }
            
            // Check win condition
            if (checkWin()) {
                gameOver = true;
                const winner = currentPlayer;
                if (learningEnabled) {
                    learnFromGameResult(winner);
                }
                showGameOverlay(winner);
            } else {
                // Switch player
                currentPlayer = currentPlayer === WHITE ? BLACK : WHITE;
                updateUI();
                
                // Check if new player has moves
                if (!hasMoves(currentPlayer)) {
                    gameOver = true;
                    const winner = currentPlayer === WHITE ? BLACK : WHITE;
                    if (learningEnabled) {
                        learnFromGameResult(winner);
                    }
                    showGameOverlay(winner);
                } else {
                    // Bot move
                    if (botEnabled && currentPlayer === BLACK && !gameOver) {
                        setTimeout(() => botMove(), 500);
                    }
                }
            }
        } else {
            // Select new piece or deselect
            if (piece && canPlayerMovePiece(piece)) {
                selectedCell = [row, col];
            } else {
                selectedCell = null;
            }
        }
    } else {
        // Select piece
        if (piece && canPlayerMovePiece(piece)) {
            selectedCell = [row, col];
        }
    }
    
    renderBoard();
    highlightMoves();
}

// Check if player can move this piece
function canPlayerMovePiece(piece) {
    if (!piece) return false;
    
    if (piece.type === MAIN) {
        return piece.color === currentPlayer;
    } else {
        // Blocker: can move if top color matches current player
        return piece.color === currentPlayer;
    }
}

// Check if move is valid
function isValidMove(fromRow, fromCol, toRow, toCol) {
    const piece = board[fromRow][fromCol];
    if (!piece) return false;
    
    // Can't move to occupied cell
    if (board[toRow][toCol] !== null) return false;
    
    if (piece.type === MAIN) {
        // Main pieces move straight (horizontal or vertical)
        const rowDiff = Math.abs(toRow - fromRow);
        const colDiff = Math.abs(toCol - fromCol);
        
        // Must move in one direction only
        if (rowDiff === 0 && colDiff === 0) return false;
        if (rowDiff !== 0 && colDiff !== 0) return false;
        
        // Check path is clear
        if (rowDiff === 0) {
            // Horizontal move
            const step = toCol > fromCol ? 1 : -1;
            for (let c = fromCol + step; c !== toCol; c += step) {
                if (board[fromRow][c] !== null) return false;
            }
        } else {
            // Vertical move
            const step = toRow > fromRow ? 1 : -1;
            for (let r = fromRow + step; r !== toRow; r += step) {
                if (board[r][fromCol] !== null) return false;
            }
        }
        
        return true;
    } else {
        // Blockers move diagonally
        const rowDiff = Math.abs(toRow - fromRow);
        const colDiff = Math.abs(toCol - fromCol);
        
        if (rowDiff !== colDiff) return false;
        if (rowDiff === 0) return false;
        
        // Check path is clear
        const rowStep = toRow > fromRow ? 1 : -1;
        const colStep = toCol > fromCol ? 1 : -1;
        
        let r = fromRow + rowStep;
        let c = fromCol + colStep;
        while (r !== toRow && c !== toCol) {
            if (board[r][c] !== null) return false;
            r += rowStep;
            c += colStep;
        }
        
        return true;
    }
}

// Move piece
function movePiece(fromRow, fromCol, toRow, toCol) {
    const piece = board[fromRow][fromCol];
    board[toRow][toCol] = piece;
    board[fromRow][fromCol] = null;
    
    // Flip blocker after move
    if (piece.type === BLOCKER) {
        piece.color = piece.color === WHITE ? BLACK : WHITE;
    }
}

// Highlight possible moves
function highlightMoves() {
    if (!selectedCell) return;
    
    const [row, col] = selectedCell;
    const piece = board[row][col];
    if (!piece || !canPlayerMovePiece(piece)) return;
    
    for (let r = 0; r < BOARD_SIZE; r++) {
        for (let c = 0; c < BOARD_SIZE; c++) {
            if (isValidMove(row, col, r, c)) {
                const cell = document.querySelector(`[data-row="${r}"][data-col="${c}"]`);
                if (cell) {
                    cell.classList.add('possible-move');
                }
            }
        }
    }
    
    // Highlight selected cell
    const selectedCellEl = document.querySelector(`[data-row="${row}"][data-col="${col}"]`);
    if (selectedCellEl) {
        selectedCellEl.classList.add('selected');
    }
}

// Check win condition
function checkWin() {
    let whiteFinished = 0;
    let blackFinished = 0;
    
    // Check top row (row 7) for white main pieces
    for (let col = 0; col < BOARD_SIZE; col++) {
        const piece = board[7][col];
        if (piece && piece.type === MAIN && piece.color === WHITE) {
            whiteFinished++;
        }
    }
    
    // Check bottom row (row 0) for black main pieces
    for (let col = 0; col < BOARD_SIZE; col++) {
        const piece = board[0][col];
        if (piece && piece.type === MAIN && piece.color === BLACK) {
            blackFinished++;
        }
    }
    
    document.getElementById('whiteFinished').textContent = whiteFinished;
    document.getElementById('blackFinished').textContent = blackFinished;
    
    return whiteFinished === 6 || blackFinished === 6;
}

// Check if opponent can flip this blocker at given position
function canOpponentFlipBlocker(row, col) {
    const piece = board[row][col];
    if (!piece || piece.type !== BLOCKER) return false;
    
    // Check if opponent (white) can move this blocker
    const originalPlayer = currentPlayer;
    currentPlayer = WHITE;
    
    // Check if white can move this blocker (meaning it's white side up)
    if (piece.color === WHITE) {
        for (let toRow = 0; toRow < BOARD_SIZE; toRow++) {
            for (let toCol = 0; toCol < BOARD_SIZE; toCol++) {
                if (isValidMove(row, col, toRow, toCol)) {
                    currentPlayer = originalPlayer;
                    return true;
                }
            }
        }
    }
    
    currentPlayer = originalPlayer;
    return false;
}

// Count how many main pieces are still on starting side
function countMainPiecesOnStart(player) {
    let count = 0;
    const startRow = player === BLACK ? 7 : 0;
    for (let col = 0; col < BOARD_SIZE; col++) {
        const piece = board[startRow][col];
        if (piece && piece.type === MAIN && piece.color === player) {
            count++;
        }
    }
    return count;
}

// Check if a piece on finish line blocks other pieces from moving forward
function isBlockingOtherPieces(row, col, player) {
    if (row !== (player === BLACK ? 0 : 7)) return false; // Not on finish line
    
    let blockingCount = 0;
    const goalRow = player === BLACK ? 0 : 7;
    
    // Check if this piece blocks vertical path for other main pieces
    for (let r = goalRow + (player === BLACK ? 1 : -1); 
         r >= 0 && r < BOARD_SIZE; 
         r += (player === BLACK ? 1 : -1)) {
        const piece = board[r][col];
        if (piece && piece.type === MAIN && piece.color === player) {
            // This piece is blocking another main piece from reaching goal
            blockingCount++;
        }
    }
    
    return blockingCount > 0;
}

// SIMPLIFIED: Equal base weights, learning will adjust them
function evaluateMove(from, to, piece) {
    const [fromRow, fromCol] = from;
    const [toRow, toCol] = to;
    const goalRow = 0; // For black
    
    // Start with equal base score - learning will adjust
    let score = 100; // Base score for all moves
    
    if (piece.type === MAIN) {
        // If already on goal row - DON'T MOVE unless blocking
        if (fromRow === goalRow) {
            const isBlocking = isBlockingOtherPieces(fromRow, fromCol, piece.color);
            if (isBlocking && fromRow === toRow) {
                return 50; // Small positive for clearing path
            }
            return -1000; // Don't move finished pieces
        }
        
        // Simple progress bonus (learning will adjust these weights)
        const progress = fromRow - toRow; // Positive = forward
        score += progress * 10; // Small base bonus for forward progress
        
        // Small bonus for reaching goal
        if (toRow === goalRow) {
            score += 50;
        }
        
        // Small penalty for sideways/backward
        if (progress <= 0) {
            score -= 20;
        }
        
    } else {
        // Blockers: slightly lower base, but learning can change this
        score = 50; // Lower base for blockers
        
        // Check if blocker blocks our own piece - THIS IS CRITICAL!
        let blocksMainPiece = false;
        for (let r = fromRow + 1; r < BOARD_SIZE; r++) {
            const p = board[r][fromCol];
            if (p && p.type === MAIN && p.color === BLACK) {
                blocksMainPiece = true;
                // MUCH bigger bonus for opening path - this is very important!
                score += 150; // Increased from 30 - now blockers that open paths get 200 total
                break;
            }
        }
        
        // Check if will be flipped
        const testPiece = {...piece};
        board[toRow][toCol] = testPiece;
        board[fromRow][fromCol] = null;
        testPiece.color = testPiece.color === WHITE ? BLACK : WHITE;
        const willBeFlippable = canOpponentFlipBlocker(toRow, toCol);
        board[fromRow][fromCol] = piece;
        board[toRow][toCol] = null;
        
        if (willBeFlippable) {
            score -= 20; // Increased penalty
        }
        
        // Extra bonus if blocker is threatened (needs to move)
        if (canOpponentFlipBlocker(fromRow, fromCol)) {
            score += 50; // Urgent to move threatened blocker
        }
    }
    
    return score;
}

// Evaluate overall board position for a player
function evaluatePosition(player) {
    let score = 0;
    const goalRow = player === BLACK ? 0 : 7;
    
    // Count pieces on goal row
    let onGoal = 0;
    for (let col = 0; col < BOARD_SIZE; col++) {
        const piece = board[goalRow][col];
        if (piece && piece.type === MAIN && piece.color === player) {
            onGoal++;
        }
    }
    score += onGoal * 1000; // Huge bonus for pieces on goal
    
    // Evaluate main pieces progress
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const piece = board[row][col];
            if (piece && piece.type === MAIN && piece.color === player) {
                const distanceToGoal = Math.abs(row - goalRow);
                score += (7 - distanceToGoal) * 50; // Closer = better
            }
        }
    }
    
    // Evaluate blocker control
    let controlledBlockers = 0;
    let opponentControlledBlockers = 0;
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const piece = board[row][col];
            if (piece && piece.type === BLOCKER) {
                if (piece.color === player) {
                    controlledBlockers++;
                } else {
                    opponentControlledBlockers++;
                }
            }
        }
    }
    score += (controlledBlockers - opponentControlledBlockers) * 30;
    
    return score;
}

// Check if move blocks opponent
function blocksOpponent(from, to) {
    const [toRow, toCol] = to;
    let blocks = 0;
    
    // Check if blocking opponent's main pieces paths
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const piece = board[row][col];
            if (piece && piece.type === MAIN && piece.color === WHITE) {
                const goalRow = 7; // White's goal
                const distanceToGoal = goalRow - row;
                
                // Check if this move blocks vertical path to goal
                if (row < toRow && toRow < goalRow && col === toCol) {
                    // Calculate how critical this block is
                    const blockValue = (goalRow - toRow) * 20; // Closer to goal = more valuable block
                    blocks += blockValue;
                    
                    // Extra bonus if blocking piece that's close to goal
                    if (distanceToGoal <= 2) {
                        blocks += 60;
                    }
                }
                
                // Check if blocking horizontal path
                if (row === toRow && Math.abs(col - toCol) <= 2) {
                    blocks += 25;
                }
                
                // Check if blocking diagonal path (for blockers)
                const rowDiff = Math.abs(toRow - row);
                const colDiff = Math.abs(toCol - col);
                if (rowDiff === colDiff && rowDiff > 0 && rowDiff <= 3) {
                    blocks += 20;
                }
            }
        }
    }
    
    return blocks;
}

// Get all possible moves for a player
function getAllMoves(player) {
    const moves = [];
    const originalPlayer = currentPlayer;
    currentPlayer = player;
    
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            const piece = board[row][col];
            if (piece && canPlayerMovePiece(piece)) {
                for (let toRow = 0; toRow < BOARD_SIZE; toRow++) {
                    for (let toCol = 0; toCol < BOARD_SIZE; toCol++) {
                        if (isValidMove(row, col, toRow, toCol)) {
                            const score = evaluateMove([row, col], [toRow, toCol], piece);
                            const blockScore = blocksOpponent([row, col], [toRow, toCol]);
                            moves.push({
                                from: [row, col],
                                to: [toRow, toCol],
                                piece: piece,
                                score: score + blockScore
                            });
                        }
                    }
                }
            }
        }
    }
    
    currentPlayer = originalPlayer;
    return moves;
}

// Check if player has any moves
function hasMoves(player) {
    const moves = getAllMoves(player);
    return moves.length > 0;
}

// Bot move with difficulty levels
function botMove() {
    if (gameOver || currentPlayer !== BLACK) return;
    
    console.log(`\n\n╔════════════════════════════════════════╗`);
    console.log(`║  ХОД БОТА (${botDifficulty.toUpperCase()})  ║`);
    console.log(`╚════════════════════════════════════════╝`);
    
    logPositionEvaluation(BLACK);
    
    // Check for learned moves first
    let learnedMove = null;
    if (learningEnabled) {
        learnedMove = getLearnedMove(BLACK);
        if (learnedMove) {
            const pieceTypeName = (learnedMove.pieceType || (learnedMove.move && learnedMove.move.startsWith('MAIN-') ? MAIN : BLOCKER)) === MAIN ? 'MAIN' : 'BLOCKER';
            console.log(`🧠 Найден изученный ход: ${pieceTypeName} [${learnedMove.from[0]},${learnedMove.from[1]}] → [${learnedMove.to[0]},${learnedMove.to[1]}]`);
            console.log(`   Улучшение: ${learnedMove.avgImprovement.toFixed(0)}, Использован: ${learnedMove.count} раз`);
        }
    }
    
    const moves = getAllMoves(BLACK);
    if (moves.length === 0) {
        console.log(`\n❌ У БОТА НЕТ ДОСТУПНЫХ ХОДОВ!`);
        gameOver = true;
        if (learningEnabled) {
            learnFromGameResult(WHITE);
        }
        showGameOverlay(WHITE);
        renderBoard();
        return;
    }
    
    // LEARNING: Apply learned improvements to move scores
        if (learnedMove) {
            // Normalize from/to to arrays if they're stored as strings
            let fromArr = Array.isArray(learnedMove.from) ? learnedMove.from : 
                         (typeof learnedMove.from === 'string' ? learnedMove.from.split(',').map(Number) : 
                         [learnedMove.from[0], learnedMove.from[1]]);
            let toArr = Array.isArray(learnedMove.to) ? learnedMove.to : 
                       (typeof learnedMove.to === 'string' ? learnedMove.to.split(',').map(Number) : 
                       [learnedMove.to[0], learnedMove.to[1]]);
            
            // Get piece type from learned move (stored in move key or pieceType field)
            const learnedPieceType = learnedMove.pieceType || 
                                   (learnedMove.move && learnedMove.move.startsWith('MAIN-') ? MAIN : 
                                   (learnedMove.move && learnedMove.move.startsWith('BLOCKER-') ? BLOCKER : null));
            
            // IMPORTANT: Check if this move is actually available in current position
            // Learned move might be from a similar but different position
            const learnedMoveStr = `${fromArr[0]},${fromArr[1]}-${toArr[0]},${toArr[1]}`;
            let found = false;
            moves.forEach(move => {
                const moveStr = `${move.from[0]},${move.from[1]}-${move.to[0]},${move.to[1]}`;
                // Match both coordinates AND piece type!
                if (moveStr === learnedMoveStr && move.piece.type === learnedPieceType) {
                    found = true;
                    // LEARNING BOOST: Apply learned improvement directly to score
                    // avgImprovement can be positive (good) or negative (bad)
                    // STRONGER penalty for bad moves - multiply by 3 instead of 2
                    const learningBoost = learnedMove.avgImprovement * (learnedMove.avgImprovement < 0 ? 3 : 2); // Stronger penalty for bad moves
                    move.score += learningBoost;
                    move.learned = true;
                    move.learnedBoost = learningBoost;
                    move.learnedCount = learnedMove.count;
                    const pieceTypeName = learnedPieceType === MAIN ? 'MAIN' : 'BLOCKER';
                    const boostSign = learningBoost >= 0 ? '+' : '';
                    console.log(`🧠 Обучение: ход ${pieceTypeName} [${fromArr[0]},${fromArr[1]}]→[${toArr[0]},${toArr[1]}] ${boostSign}${learningBoost.toFixed(0)} (улучшение: ${learnedMove.avgImprovement.toFixed(0)}, использован: ${learnedMove.count} раз)`);
                }
            });
            
            if (!found) {
                const pieceTypeName = learnedPieceType === MAIN ? 'MAIN' : 'BLOCKER';
                console.log(`⚠️ Изученный ход ${pieceTypeName} [${fromArr[0]},${fromArr[1]}]→[${toArr[0]},${toArr[1]}] недоступен в текущей позиции (из другой позиции)`);
            }
        } else {
            console.log(`🧠 Изученные ходы для этой позиции не найдены (всего изучено: ${learnedMoves.size} позиций)`);
        }
    
    // Also check ALL learned moves for similar positions and apply small bonuses
    if (learningEnabled && learnedMoves.size > 0) {
        moves.forEach(move => {
            // Check if this move was learned in similar positions
            learnedMoves.forEach((storedMoves, signature) => {
                if (signature.startsWith('BLACK:')) {
                    storedMoves.forEach(learned => {
                        const learnedFrom = Array.isArray(learned.from) ? learned.from : 
                                          (typeof learned.from === 'string' ? learned.from.split(',').map(Number) : [learned.from[0], learned.from[1]]);
                        const learnedTo = Array.isArray(learned.to) ? learned.to : 
                                         (typeof learned.to === 'string' ? learned.to.split(',').map(Number) : [learned.to[0], learned.to[1]]);
                        
                        // Get learned piece type
                        const learnedPieceType = learned.pieceType || 
                                               (learned.move && learned.move.startsWith('MAIN-') ? MAIN : 
                                               (learned.move && learned.move.startsWith('BLOCKER-') ? BLOCKER : null));
                        
                        // If same move pattern AND same piece type, apply small bonus
                        if (move.from[0] === learnedFrom[0] && move.from[1] === learnedFrom[1] &&
                            move.to[0] === learnedTo[0] && move.to[1] === learnedTo[1] &&
                            move.piece.type === learnedPieceType) {
                            if (learned.avgImprovement > 0 && !move.learned) {
                                move.score += learned.avgImprovement * 0.5; // Smaller bonus for similar positions
                            }
                        }
                    });
                }
            });
        });
    }
    
    let selectedMove;
    
    // Sort all moves by score (highest first)
    moves.sort((a, b) => b.score - a.score);
    
    // Separate main piece moves and blocker moves
    // IMPORTANT: Don't filter out negative scores - we need to see bad learned moves!
    // But prioritize moves with positive scores
    const mainMoves = moves.filter(m => m.piece.type === MAIN);
    const blockerMoves = moves.filter(m => m.piece.type === BLOCKER);
    
    // Log learned moves with negative scores (bad moves we should avoid)
    if (learningEnabled) {
        const badLearnedMoves = moves.filter(m => m.learned && m.learnedBoost < 0);
        if (badLearnedMoves.length > 0) {
            console.log(`⚠️ Найдено ${badLearnedMoves.length} изученных ПЛОХИХ ходов (будут избегаться):`);
            badLearnedMoves.slice(0, 3).forEach(m => {
                const pieceTypeName = m.piece.type === MAIN ? 'MAIN' : 'BLOCKER';
                console.log(`   ❌ ${pieceTypeName} [${m.from[0]},${m.from[1]}]→[${m.to[0]},${m.to[1]}] оценка: ${m.score.toFixed(0)} (штраф: ${m.learnedBoost.toFixed(0)})`);
            });
        }
    }
    
    console.log(`\n[${botDifficulty.toUpperCase()}] Анализ: ${mainMoves.length} ходов основными (положительных), ${blockerMoves.length} блокерами`);
    
    switch (botDifficulty) {
        case 'easy': {
            // Easy: Some randomness, but consider blockers that open paths
            const criticalBlockers = blockerMoves.filter(m => {
                const fromRow = m.from[0];
                const fromCol = m.from[1];
                for (let r = fromRow + 1; r < BOARD_SIZE; r++) {
                    const piece = board[r][fromCol];
                    if (piece && piece.type === MAIN && piece.color === BLACK) {
                        return true;
                    }
                }
                return false;
            });
            
            if (criticalBlockers.length > 0 && mainMoves.length > 0) {
                // Sometimes use blocker if it opens path
                if (Math.random() < 0.3) { // 30% chance to use blocker
                    criticalBlockers.sort((a, b) => b.score - a.score);
                    selectedMove = criticalBlockers[0];
                    console.log(`[EASY] Используем блокер для освобождения прохода (оценка: ${selectedMove.score.toFixed(0)})`);
                } else {
                    const topMoves = mainMoves.slice(0, Math.max(1, Math.ceil(mainMoves.length * 0.5)));
                    selectedMove = topMoves[Math.floor(Math.random() * topMoves.length)];
                    console.log(`[EASY] Выбран случайный ход из ${topMoves.length} лучших основными`);
                }
            } else if (mainMoves.length > 0) {
                // Pick from top 50% of main moves
                const topMoves = mainMoves.slice(0, Math.max(1, Math.ceil(mainMoves.length * 0.5)));
                selectedMove = topMoves[Math.floor(Math.random() * topMoves.length)];
                console.log(`[EASY] Выбран случайный ход из ${topMoves.length} лучших основными`);
            } else {
                // No good main moves, use any move
                selectedMove = moves[Math.floor(Math.random() * moves.length)];
                console.log(`[EASY] Нет хороших ходов основными, выбран случайный`);
            }
            logBotAnalysis(moves, selectedMove, 'easy');
            break;
        }
            
        case 'medium': {
            // Medium: Pick best main piece move, but consider blockers that open paths
            // Check for critical blockers first
            const criticalBlockers = blockerMoves.filter(m => {
                const fromRow = m.from[0];
                const fromCol = m.from[1];
                for (let r = fromRow + 1; r < BOARD_SIZE; r++) {
                    const piece = board[r][fromCol];
                    if (piece && piece.type === MAIN && piece.color === BLACK) {
                        return true;
                    }
                }
                return false;
            });
            
            if (criticalBlockers.length > 0 && mainMoves.length > 0) {
                criticalBlockers.sort((a, b) => b.score - a.score);
                const bestBlocker = criticalBlockers[0];
                const topMain = mainMoves[0];
                
                // Check if main move is from starting row (row 7) - these are VERY important!
                const isMainFromStart = topMain.from[0] === 7;
                
                // Use blocker ONLY if main move is NOT from start AND blocker is much better
                // OR if main move is from start but score is very low (< 50)
                if (isMainFromStart && topMain.score >= 50) {
                    // ALWAYS prioritize moves from starting row!
                    const topMoves = mainMoves.filter(m => m.from[0] === 7).slice(0, Math.max(1, Math.ceil(mainMoves.filter(m => m.from[0] === 7).length * 0.25)));
                    selectedMove = topMoves[Math.floor(Math.random() * topMoves.length)];
                    console.log(`[MEDIUM] Приоритет: ход со старта основной фишкой (оценка: ${selectedMove.score.toFixed(0)}) вместо блокера`);
                } else if (bestBlocker.score > 50 && topMain.score < 150 && !isMainFromStart) {
                    selectedMove = bestBlocker;
                    console.log(`[MEDIUM] Используем блокер для освобождения прохода (оценка: ${selectedMove.score.toFixed(0)})`);
                } else {
                    const topMoves = mainMoves.slice(0, Math.max(1, Math.ceil(mainMoves.length * 0.25)));
                    selectedMove = topMoves[Math.floor(Math.random() * topMoves.length)];
                    console.log(`[MEDIUM] Выбран из ${topMoves.length} лучших ходов основными`);
                }
            } else if (mainMoves.length > 0) {
                // Filter out moves with negative scores (bad learned moves)
                const positiveMainMoves = mainMoves.filter(m => m.score > 0);
                if (positiveMainMoves.length > 0) {
                    const topMoves = positiveMainMoves.slice(0, Math.max(1, Math.ceil(positiveMainMoves.length * 0.25)));
                    selectedMove = topMoves[Math.floor(Math.random() * topMoves.length)];
                    console.log(`[MEDIUM] Выбран из ${topMoves.length} лучших ходов основными`);
                } else {
                    // All moves are bad, pick least bad
                    selectedMove = mainMoves[0];
                    console.log(`[MEDIUM] ⚠️ Все ходы имеют отрицательную оценку, выбран наименее плохой`);
                }
            } else {
                // No good main moves - try blockers that open paths
                const goodBlockers = blockerMoves.filter(m => m.score > 0);
                if (goodBlockers.length > 0) {
                    goodBlockers.sort((a, b) => b.score - a.score);
                    selectedMove = goodBlockers[0];
                    console.log(`[MEDIUM] Используем блокер для освобождения прохода`);
                } else {
                    // Pick best available move
                    selectedMove = moves[0];
                    console.log(`[MEDIUM] Используем лучший доступный ход`);
                }
            }
            
            // LEARNING: Prefer learned moves
            if (learningEnabled) {
                const learnedMovesList = moves.filter(m => m.learned);
                if (learnedMovesList.length > 0) {
                    learnedMovesList.sort((a, b) => b.score - a.score);
                    const bestLearned = learnedMovesList[0];
                    
                    // Use learned move if it's in top 5 moves OR has good improvement
                    const top5Moves = moves.slice(0, 5);
                    if (top5Moves.includes(bestLearned) || bestLearned.learnedBoost > 50) {
                        selectedMove = bestLearned;
                        console.log(`🧠 [MEDIUM] Используем изученный ход (оценка: ${selectedMove.score.toFixed(0)})`);
                    }
                }
            }
            
            logBotAnalysis(moves, selectedMove, 'medium');
            break;
        }
            
        case 'hard': {
            // Hard: ALWAYS pick the best main piece move (deterministic and smart)
            
            // Check for immediate win
            for (const move of mainMoves) {
                const testPiece = board[move.from[0]][move.from[1]];
                board[move.to[0]][move.to[1]] = testPiece;
                board[move.from[0]][move.from[1]] = null;
                
                let blackFinished = 0;
                for (let col = 0; col < BOARD_SIZE; col++) {
                    const piece = board[0][col];
                    if (piece && piece.type === MAIN && piece.color === BLACK) {
                        blackFinished++;
                    }
                }
                
                board[move.from[0]][move.from[1]] = testPiece;
                board[move.to[0]][move.to[1]] = null;
                
                if (blackFinished === 6) {
                    console.log(`[HARD] ✅ НАЙДЕН ВЫИГРЫШНЫЙ ХОД!`);
                    selectedMove = move;
                    break;
                }
            }
            
            if (!selectedMove) {
                // Check if any blocker opens a critical path (even if main moves exist)
                const criticalBlockers = blockerMoves.filter(m => {
                    // Check if this blocker is blocking a main piece
                    const fromRow = m.from[0];
                    const fromCol = m.from[1];
                    for (let r = fromRow + 1; r < BOARD_SIZE; r++) {
                        const piece = board[r][fromCol];
                        if (piece && piece.type === MAIN && piece.color === BLACK) {
                            return true; // This blocker blocks a main piece!
                        }
                    }
                    return false;
                });
                
                if (criticalBlockers.length > 0 && mainMoves.length > 0) {
                    // Compare best blocker with best main move
                    criticalBlockers.sort((a, b) => b.score - a.score);
                    const bestBlocker = criticalBlockers[0];
                    const bestMain = mainMoves[0];
                    
                    // Use blocker if it's blocking a main piece AND score is reasonable
                    if (bestBlocker.score > 50 && bestMain.score < 200) {
                        selectedMove = bestBlocker;
                        console.log(`[HARD] Используем блокер для освобождения прохода (оценка: ${selectedMove.score.toFixed(0)}) вместо основного (${bestMain.score.toFixed(0)})`);
                    } else {
                        selectedMove = bestMain;
                        console.log(`[HARD] Выбран ЛУЧШИЙ ход основной фишкой (оценка: ${selectedMove.score.toFixed(0)})`);
                    }
                } else if (mainMoves.length > 0) {
                    // ALWAYS pick THE BEST main piece move (no randomness)
                    selectedMove = mainMoves[0]; // Highest score
                    console.log(`[HARD] Выбран ЛУЧШИЙ ход основной фишкой (оценка: ${selectedMove.score.toFixed(0)})`);
                } else {
                    // No good main moves - use blocker to open path
                    const goodBlockers = blockerMoves.filter(m => m.score > 0);
                    if (goodBlockers.length > 0) {
                        goodBlockers.sort((a, b) => b.score - a.score);
                        selectedMove = goodBlockers[0];
                        console.log(`[HARD] Используем блокер для освобождения прохода (оценка: ${selectedMove.score.toFixed(0)})`);
                    } else {
                        // Use best available move (even if negative score)
                        selectedMove = moves[0];
                        console.log(`[HARD] Используем лучший доступный ход (оценка: ${selectedMove.score.toFixed(0)})`);
                    }
                }
            }
            
            // LEARNING: Strongly prefer learned moves if they exist
            if (learningEnabled) {
                const learnedMovesList = moves.filter(m => m.learned);
                if (learnedMovesList.length > 0) {
                    // Sort learned moves by score
                    learnedMovesList.sort((a, b) => b.score - a.score);
                    const bestLearned = learnedMovesList[0];
                    
                    // Use learned move if it's in top 3 moves OR has positive improvement
                    const top3Moves = moves.slice(0, 3);
                    if (top3Moves.includes(bestLearned) || bestLearned.learnedBoost > 0) {
                        selectedMove = bestLearned;
                        console.log(`🧠 [HARD] Используем изученный ход (оценка: ${selectedMove.score.toFixed(0)}, улучшение: ${selectedMove.learnedBoost?.toFixed(0) || 0})`);
                    }
                }
            }
            
            logBotAnalysis(moves, selectedMove, 'hard');
            break;
        }
    }
    
    // Execute move
    logMove(BLACK, selectedMove.from, selectedMove.to, selectedMove.piece, `Бот выбрал этот ход`);
    
    // Record bot's move for learning
    if (learningEnabled) {
        const positionBefore = evaluatePosition(BLACK);
        // IMPORTANT: Get signature BEFORE the move (that's when the move was learned)
        const positionSignature = getPositionSignature(BLACK);
        movePiece(selectedMove.from[0], selectedMove.from[1], selectedMove.to[0], selectedMove.to[1]);
        const positionAfter = evaluatePosition(BLACK);
        
        // Store in history with position signature for immediate learning
        gameHistory.push({
            player: BLACK,
            pieceType: selectedMove.piece.type, // Store piece type
            from: selectedMove.from,
            to: selectedMove.to,
            positionBefore: positionBefore,
            positionAfter: positionAfter,
            positionSignature: positionSignature // Save signature BEFORE move for immediate learning
        });
        
        // Always store last bot move for potential manual rating (if learning enabled)
        if (learningEnabled) {
            pendingBotMoveForRating = {
                from: selectedMove.from,
                to: selectedMove.to,
                pieceType: selectedMove.piece.type,
                positionSignature: positionSignature
            };
            // Enable rate button
            const rateBtn = document.getElementById('rateLastMoveBtn');
            if (rateBtn) rateBtn.disabled = false;
        }
        
        // Learn from bot's move
        learnFromMove(BLACK, selectedMove.from, selectedMove.to, positionBefore, positionAfter);
    } else {
        movePiece(selectedMove.from[0], selectedMove.from[1], selectedMove.to[0], selectedMove.to[1]);
    }
    
    logPositionEvaluation(BLACK);
    
    // Check win
    if (checkWin()) {
        console.log(`\n🎉 БОТ ВЫИГРАЛ!`);
        gameOver = true;
        if (learningEnabled) {
            learnFromGameResult(BLACK);
        }
        showGameOverlay(BLACK);
        pendingBotMoveForRating = null; // Clear pending rating on game end
        const rateBtn = document.getElementById('rateLastMoveBtn');
        if (rateBtn) rateBtn.disabled = true;
    } else {
        currentPlayer = WHITE;
        updateUI();
        
        // Check if white player has moves
        if (!hasMoves(WHITE)) {
            console.log(`\n❌ У БЕЛОГО НЕТ ДОСТУПНЫХ ХОДОВ!`);
            gameOver = true;
            if (learningEnabled) {
                learnFromGameResult(BLACK);
            }
            showGameOverlay(BLACK);
        }
    }
    
    renderBoard();
}

// Update UI
function updateUI() {
    document.getElementById('currentPlayer').textContent = 
        currentPlayer === WHITE ? 'Белый' : 'Черный';
    document.getElementById('currentPlayer').style.background = 
        currentPlayer === WHITE ? '#fff' : '#333';
    document.getElementById('currentPlayer').style.color = 
        currentPlayer === WHITE ? '#333' : '#fff';
}

// Show message
function showMessage(text, type = 'info') {
    const messageEl = document.getElementById('message');
    messageEl.textContent = text;
    messageEl.className = `message show ${type}`;
    setTimeout(() => {
        messageEl.classList.remove('show');
    }, 3000);
}

// Show game over overlay
function showGameOverlay(winner, showRematch = false) {
    const overlay = document.getElementById('gameOverlay');
    const chessboard = document.getElementById('chessboard');
    const resultTitle = document.getElementById('resultTitle');
    const resultMessage = document.getElementById('resultMessage');
    const rematchButtons = document.getElementById('rematchButtons');
    const closeBtn = document.getElementById('closeOverlayBtn');
    
    // Determine if white (player) won
    const playerWon = winner === WHITE;
    
    // Set title and message
    if (playerWon) {
        resultTitle.textContent = 'ПОБЕДА!';
        resultTitle.className = 'win';
        if (botEnabled) {
            resultMessage.textContent = 'Вы выиграли! Поздравляем!';
        } else if (isMultiplayer) {
            resultMessage.textContent = myPlayerColor === WHITE ? 'Вы выиграли! Поздравляем!' : 'Вы проиграли. Попробуйте еще раз!';
        } else {
            resultMessage.textContent = 'Белый игрок выиграл!';
        }
    } else {
        resultTitle.textContent = 'ПОРАЖЕНИЕ';
        resultTitle.className = 'lose';
        if (botEnabled) {
            resultMessage.textContent = 'Бот выиграл. Попробуйте еще раз!';
        } else if (isMultiplayer) {
            resultMessage.textContent = myPlayerColor === BLACK ? 'Вы выиграли! Поздравляем!' : 'Вы проиграли. Попробуйте еще раз!';
        } else {
            resultMessage.textContent = 'Черный игрок выиграл!';
        }
    }
    
    // Show rematch buttons in multiplayer mode
    if (showRematch && isMultiplayer) {
        rematchButtons.style.display = 'block';
        closeBtn.style.display = 'none';
    } else {
        rematchButtons.style.display = 'none';
        closeBtn.style.display = 'block';
    }
    
    // Show overlay and blur board
    chessboard.classList.add('blurred');
    overlay.classList.remove('hidden');
    
    // Auto-hide after 3 seconds in single player mode
    if (!isMultiplayer && !showRematch) {
        setTimeout(() => {
            hideGameOverlay();
        }, 3000);
    }
}

// Show new game notification
function showNewGameNotification() {
    const overlay = document.getElementById('gameOverlay');
    const chessboard = document.getElementById('chessboard');
    const resultTitle = document.getElementById('resultTitle');
    const resultMessage = document.getElementById('resultMessage');
    
    resultTitle.textContent = 'НОВАЯ ИГРА';
    resultTitle.className = 'win';
    resultMessage.textContent = 'Игра началась! Удачи!';
    
    // Show overlay and blur board
    chessboard.classList.add('blurred');
    overlay.classList.remove('hidden');
    
    // Auto-hide after 2 seconds
    setTimeout(() => {
        hideGameOverlay();
    }, 2000);
}

// Hide game over overlay
function hideGameOverlay() {
    const overlay = document.getElementById('gameOverlay');
    const chessboard = document.getElementById('chessboard');
    
    overlay.classList.add('hidden');
    chessboard.classList.remove('blurred');
}

// Event listeners
document.getElementById('newGameBtn').addEventListener('click', () => {
    initGame(true); // Show notification when button is clicked
});

document.getElementById('botEnabled').addEventListener('change', (e) => {
    botEnabled = e.target.checked;
    const difficultySelect = document.getElementById('botDifficulty');
    difficultySelect.disabled = !botEnabled;
    
    if (botEnabled && currentPlayer === BLACK && !gameOver) {
        setTimeout(() => botMove(), 500);
    }
});

document.getElementById('botDifficulty').addEventListener('change', (e) => {
    botDifficulty = e.target.value;
});

document.getElementById('learningEnabled').addEventListener('change', (e) => {
    learningEnabled = e.target.checked;
    if (learningEnabled) {
        loadLearnedMoves();
        console.log('🧠 Обучение бота ВКЛЮЧЕНО');
    } else {
        console.log('🧠 Обучение бота ВЫКЛЮЧЕНО');
    }
});

// Rate last bot move button
document.getElementById('rateLastMoveBtn').addEventListener('click', () => {
    if (!learningEnabled) {
        showMessage('Включите обучение для оценки ходов', 'warning');
        return;
    }
    
    if (!pendingBotMoveForRating) {
        showMessage('Нет последнего хода бота для оценки', 'warning');
        return;
    }
    
    showRatingOverlay();
});

document.getElementById('clearLearningBtn').addEventListener('click', () => {
    if (confirm('Очистить все изученные ходы?')) {
        learnedMoves.clear();
        localStorage.removeItem('botLearnedMoves');
        console.log('🧠 Обучение очищено');
        showMessage('Обучение очищено', 'info');
    }
});

// Export learning button
document.getElementById('exportLearningBtn').addEventListener('click', () => {
    if (learnedMoves.size === 0) {
        showMessage('Нет данных для экспорта', 'warning');
        return;
    }
    exportLearnedMoves();
});

// Import learning button
document.getElementById('importLearningBtn').addEventListener('click', () => {
    document.getElementById('importLearningFile').click();
});

// File input handler
document.getElementById('importLearningFile').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = (event) => {
        try {
            importLearnedMoves(event.target.result);
        } catch (error) {
            showMessage('Ошибка чтения файла: ' + error.message, 'error');
        }
    };
    reader.onerror = () => {
        showMessage('Ошибка чтения файла', 'error');
    };
    reader.readAsText(file);
    
    // Reset input
    e.target.value = '';
});

// Close overlay button handler
document.getElementById('closeOverlayBtn').addEventListener('click', () => {
    hideGameOverlay();
});

// Rematch buttons handlers
const rematchYesBtn = document.getElementById('rematchYesBtn');
const rematchNoBtn = document.getElementById('rematchNoBtn');
const mainMenuBtn = document.getElementById('mainMenuBtn');

if (rematchYesBtn) {
    rematchYesBtn.addEventListener('click', () => {
        if (isMultiplayer && socket) {
            socket.emit('requestRematch', { roomId });
            rematchYesBtn.disabled = true;
            rematchYesBtn.textContent = 'Ожидание ответа...';
        }
    });
}

if (rematchNoBtn) {
    rematchNoBtn.addEventListener('click', () => {
        if (isMultiplayer && socket) {
            socket.emit('declineRematch', { roomId });
        }
        // Redirect to main menu
        window.location.href = 'index.html';
    });
}

if (mainMenuBtn) {
    mainMenuBtn.addEventListener('click', () => {
        if (isMultiplayer && socket) {
            socket.disconnect();
        }
        window.location.href = 'index.html';
    });
}

// Rating buttons handlers
document.getElementById('goodMoveBtn').addEventListener('click', () => {
    applyManualRating('good');
    hideRatingOverlay();
});

document.getElementById('badMoveBtn').addEventListener('click', () => {
    applyManualRating('bad');
    hideRatingOverlay();
});

document.getElementById('skipRatingBtn').addEventListener('click', () => {
    // Don't clear pendingBotMoveForRating - user might want to rate later
    hideRatingOverlay();
});

// Hide learning controls by default on page load
document.body.classList.add('learning-controls-hidden');

// Check if multiplayer mode
const urlParams = new URLSearchParams(window.location.search);
const urlRoom = urlParams.get('room');
const urlPlayer = urlParams.get('player');

// Only use URL parameters for multiplayer detection
// If no URL params, clear multiplayer data from localStorage (local game)
if (!urlRoom && !urlPlayer) {
    // Local game - clear multiplayer data
    localStorage.removeItem('multiplayerRoomId');
    localStorage.removeItem('multiplayerPlayerId');
    roomId = null;
    myPlayerId = null;
} else {
    // Multiplayer mode - use URL params, fallback to localStorage for reconnection
    roomId = urlRoom || localStorage.getItem('multiplayerRoomId');
    myPlayerId = urlPlayer || localStorage.getItem('multiplayerPlayerId');
}

console.log('Multiplayer check:', { roomId, myPlayerId, urlRoom, urlPlayer });

if (roomId) {
    // Try to get playerId from localStorage if not in URL (for reconnection)
    if (!myPlayerId && urlRoom) {
        myPlayerId = localStorage.getItem('multiplayerPlayerId');
        console.log('Got playerId from localStorage for reconnection:', myPlayerId);
    }
    
    if (myPlayerId) {
    // Multiplayer mode
    isMultiplayer = true;
    botEnabled = false; // Disable bot in multiplayer
    document.body.classList.add('multiplayer-mode'); // Add class to hide learning buttons
    document.body.classList.remove('learning-controls-hidden'); // Remove hidden class in multiplayer
    const botCheckbox = document.getElementById('botEnabled');
    if (botCheckbox) botCheckbox.disabled = true;
    
    // Initialize empty board first so it renders
    board = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
    renderBoard();
    
    // Initialize socket connection
    socket = io();
    
    socket.on('connect', () => {
        console.log('Connected to game server, socket ID:', socket.id);
        console.log('Joining room:', roomId, 'with playerId:', myPlayerId);
        console.log('localStorage multiplayerPlayerId:', localStorage.getItem('multiplayerPlayerId'));
        console.log('localStorage multiplayerRoomId:', localStorage.getItem('multiplayerRoomId'));
        
        // Join room with playerId for reconnection
        socket.emit('joinRoom', { roomId, playerName: 'Player', playerId: myPlayerId });
    });
    
    socket.on('error', (data) => {
        console.error('🔴 Socket error:', data);
        console.error('🔴 Error details:', JSON.stringify(data, null, 2));
        console.error('🔴 Current state:', { roomId, myPlayerId, socketId: socket.id });
        
        if (data.message) {
            // Handle "Room not found" - redirect to main menu
            if (data.message === 'Room not found') {
                console.error('🔴 Room not found. Redirecting to main menu.');
                console.error('🔴 Reason: Room was deleted or never existed. RoomId:', roomId, 'PlayerId:', myPlayerId);
                setTimeout(() => {
                    window.location.href = 'index.html';
                }, 1000);
                return;
            }
            
            // Don't show alert for "Room is full" if we're trying to reconnect
            if (data.message === 'Room is full' && myPlayerId) {
                console.error('🔴 Room is full error, but we have playerId. This might be a reconnection issue.');
                console.error('🔴 Attempting to reconnect via getRoomState...');
                // Try to get room state anyway
                socket.emit('getRoomState', { roomId, playerId: myPlayerId });
            } else {
                // Log other errors but don't spam alerts
                console.error('🔴 Error message:', data.message);
                // Only show critical errors that need user attention
                if (data.message.includes('Player not found') || data.message.includes('Game not started')) {
                    console.error('🔴 Critical error - may need user attention');
                }
            }
        }
    });
    
    // Handle room state request response
    socket.on('roomState', (data) => {
        console.log('✅ Received room state:', data);
        if (data.room && data.gameState) {
            const myPlayer = data.room.players.find(p => p.id === myPlayerId || p.socketId === socket.id);
            if (myPlayer) {
                myPlayerColor = myPlayer.color;
                board = JSON.parse(JSON.stringify(data.gameState.board));
                currentPlayer = data.gameState.currentPlayer || WHITE;
                gameOver = data.gameState.gameOver || false;
                renderBoard();
                updateUI();
            } else {
                console.error('🔴 Player not found in room state. RoomId:', roomId, 'PlayerId:', myPlayerId);
                console.error('🔴 Available players:', data.room.players.map(p => ({ id: p.id, socketId: p.socketId })));
            }
        } else {
            console.error('🔴 Invalid room state received:', data);
            console.error('🔴 Redirecting to main menu...');
            setTimeout(() => {
                window.location.href = 'index.html';
            }, 1000);
        }
    });
    
    socket.on('roomJoined', (data) => {
        console.log('Room joined event received:', data);
        // Update myPlayerId if server returned it
        if (data.playerId) {
            myPlayerId = data.playerId;
            localStorage.setItem('multiplayerPlayerId', data.playerId);
            console.log('Updated myPlayerId to:', myPlayerId);
        }
        
        // Find my player
        const myPlayer = data.room.players.find(p => p.id === myPlayerId || p.socketId === socket.id);
        if (myPlayer) {
            myPlayerColor = myPlayer.color;
            console.log('Found my player:', myPlayer);
        } else {
            console.log('Could not find my player. Room players:', data.room.players);
        }
        
        if (data.gameState && data.gameState.board) {
            console.log('Game already started, loading board state');
            board = JSON.parse(JSON.stringify(data.gameState.board));
            currentPlayer = data.gameState.currentPlayer || WHITE;
            gameOver = data.gameState.gameOver || false;
            console.log('Board loaded:', board);
            renderBoard();
            updateUI();
        } else {
            // Game not started yet, show waiting message
            console.log('Waiting for game to start...');
        }
    });
    
    socket.on('gameStarted', (data) => {
        console.log('Game started event received:', data);
        console.log('GameState:', data.gameState);
        console.log('Board:', data.gameState?.board);
        
        // Update myPlayerId
        const myPlayer = data.room.players.find(p => p.id === myPlayerId || p.socketId === socket.id);
        if (myPlayer) {
            myPlayerColor = myPlayer.color;
            if (myPlayer.id !== myPlayerId) {
                myPlayerId = myPlayer.id;
                localStorage.setItem('multiplayerPlayerId', myPlayer.id);
            }
            console.log('My player color:', myPlayerColor);
        }
        
        // Initialize game with server state
        if (data.gameState && data.gameState.board) {
            console.log('Initializing board from server state');
            board = JSON.parse(JSON.stringify(data.gameState.board));
            currentPlayer = data.gameState.currentPlayer || WHITE;
            gameOver = false;
            selectedCell = null;
            moveNumber = 0;
            
            console.log('Board after initialization:', board);
            renderBoard();
            updateUI();
        } else {
            console.error('No gameState or board in gameStarted event!');
        }
    });
    
    socket.on('moveMade', (data) => {
        const { move, gameState } = data;
        
        // Apply move from any player
        applyRemoteMove(move.from, move.to);
        currentPlayer = gameState.currentPlayer || WHITE;
        
        // Update board from server state
        if (gameState.board) {
            board = JSON.parse(JSON.stringify(gameState.board));
        }
        
        // Check win condition
        if (checkWin()) {
            gameOver = true;
            const winner = currentPlayer === WHITE ? BLACK : WHITE; // Current player just moved, so winner is opposite
            // Notify server about game end
            if (socket) {
                socket.emit('gameEnded', { roomId, winner });
            }
            // Wait a bit before showing overlay
            setTimeout(() => {
                showGameOverlay(winner, true); // Show rematch buttons
            }, 1000);
        } else {
            // Check if current player has moves
            if (!hasMoves(currentPlayer)) {
                gameOver = true;
                const winner = currentPlayer === WHITE ? BLACK : WHITE;
                // Notify server about game end
                if (socket) {
                    socket.emit('gameEnded', { roomId, winner });
                }
                // Wait a bit before showing overlay
                setTimeout(() => {
                    showGameOverlay(winner, true); // Show rematch buttons
                }, 1000);
            }
        }
        
        renderBoard();
        updateUI();
    });
    
    // Duplicate error handler removed - using the one above
    
    socket.on('rematchRequested', (data) => {
        console.log('Other player requested rematch');
        const rematchYesBtn = document.getElementById('rematchYesBtn');
        if (rematchYesBtn) {
            rematchYesBtn.textContent = 'Другой игрок хочет сыграть ещё. Согласны?';
        }
    });
    
    socket.on('rematchDeclined', (data) => {
        console.log('ℹ️ Rematch declined by other player');
        // Redirect to main menu immediately
        setTimeout(() => {
            window.location.href = 'index.html';
        }, 500);
    });
    
    socket.on('rematchStarted', (data) => {
        console.log('Rematch started:', data);
        // Reset game state
        gameOver = false;
        selectedCell = null;
        moveNumber = 0;
        gameHistory = [];
        
        if (data.gameState && data.gameState.board) {
            board = JSON.parse(JSON.stringify(data.gameState.board));
            currentPlayer = data.gameState.currentPlayer || WHITE;
            renderBoard();
            updateUI();
            hideGameOverlay();
        }
    });
    
    // Handle room state request response
    socket.on('roomState', (data) => {
        console.log('✅ Received room state:', data);
        if (data.room && data.gameState) {
            const myPlayer = data.room.players.find(p => p.id === myPlayerId || p.socketId === socket.id);
            if (myPlayer) {
                myPlayerColor = myPlayer.color;
                board = JSON.parse(JSON.stringify(data.gameState.board));
                currentPlayer = data.gameState.currentPlayer || WHITE;
                gameOver = data.gameState.gameOver || false;
                renderBoard();
                updateUI();
            } else {
                console.error('🔴 Player not found in room state. RoomId:', roomId, 'PlayerId:', myPlayerId);
                console.error('🔴 Available players:', data.room.players.map(p => ({ id: p.id, socketId: p.socketId })));
            }
        } else {
            console.error('🔴 Invalid room state received:', data);
            console.error('🔴 Redirecting to main menu...');
            setTimeout(() => {
                window.location.href = 'index.html';
            }, 1000);
        }
    });
    } // Close if (myPlayerId) block
    else if (roomId && !myPlayerId) {
        // Room ID exists but no playerId - might be reconnection issue
        console.warn('Room ID found but no playerId. Trying to reconnect...');
        isMultiplayer = true;
        botEnabled = false;
        const botCheckbox = document.getElementById('botEnabled');
        if (botCheckbox) botCheckbox.disabled = true;
        
        board = Array(BOARD_SIZE).fill(null).map(() => Array(BOARD_SIZE).fill(null));
        renderBoard();
        
        socket = io();
        socket.on('connect', () => {
            console.log('Connected, trying to get room state without playerId');
            socket.emit('getRoomState', { roomId, playerId: null });
        });
    } else {
        // Single player mode
        // Learning controls are already hidden by default (set at page load)
        botDifficulty = document.getElementById('botDifficulty').value;
        learningEnabled = document.getElementById('learningEnabled').checked;
        if (learningEnabled) {
            loadLearnedMoves();
        }
        initGame(false); // Don't show notification on page load
    }
} // Close if (roomId) block

// Show learning controls (call from console: showLearningControls())
window.showLearningControls = function() {
    if (isMultiplayer) {
        console.log('⚠️ В режиме мультиплеера кнопки обучения недоступны');
        return;
    }
    document.body.classList.remove('learning-controls-hidden');
    console.log('✅ Кнопки обучения активированы!');
    console.log('Доступные функции:');
    console.log('  - Оценить последний ход бота');
    console.log('  - Очистить обучение');
    console.log('  - Экспорт/Импорт обучения');
    console.log('  - Включить/выключить обучение');
};

// Hide learning controls (call from console: hideLearningControls())
window.hideLearningControls = function() {
    document.body.classList.add('learning-controls-hidden');
    console.log('🔒 Кнопки обучения скрыты');
};

// Show hint on page load (only in single player mode)
if (!roomId) {
    setTimeout(() => {
        console.log('%c💡 Подсказка:', 'color: #667eea; font-weight: bold; font-size: 14px;');
        console.log('Для показа кнопок обучения введите в консоли: showLearningControls()');
    }, 1000);
}

// Apply remote move
function applyRemoteMove(from, to) {
    const piece = board[from[0]][from[1]];
    if (piece) {
        board[to[0]][to[1]] = piece;
        board[from[0]][from[1]] = null;
    }
}

