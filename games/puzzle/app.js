if (window.self !== window.top) {
  document.documentElement.classList.add("in-iframe");
}

const levelsScreen = document.getElementById("levelsScreen");
const previewScreen = document.getElementById("previewScreen");
const playScreen = document.getElementById("playScreen");
const levelsGrid = document.getElementById("levelsGrid");
const previewImage = document.getElementById("previewImage");
const previewLevelLabel = document.getElementById("previewLevelLabel");
const previewTitle = document.getElementById("previewTitle");
const previewDetails = document.getElementById("previewDetails");
const playButton = document.getElementById("playButton");
const gameLevelLabel = document.getElementById("gameLevelLabel");
const progressLabel = document.getElementById("progressLabel");
const winMessage = document.getElementById("winMessage");
const winDetails = document.getElementById("winDetails");
const winRewardBadge = document.getElementById("winRewardBadge");
const doubleRewardButton = document.getElementById("doubleRewardButton");
const nextLevelButton = document.getElementById("nextLevelButton");
const progressWarning = document.getElementById("progressWarning");
const canvas = document.getElementById("puzzleCanvas");
const ctx = canvas.getContext("2d");
const progressStorageKey = "puzzle-adventure-unlocked-level";
const claimedStorageKey = "puzzle-adventure-claimed-levels";

const assetFiles = [
  "farm_.jpg",
  "farm_ (1).jpg",
  "farm_ (2).jpg",
  "farm_ (3).jpg",
  "farm_ (4).jpg",
  "farm_ (5).jpg",
  "farm_ (6).jpg",
  "farm_ (7).jpg",
  "farm_ (8).jpg",
  "farm_ (9).jpg",
  "farm_ (10).jpg",
  "farm_ (11).jpg",
  "farm_ (12).jpg",
  "farm_ (13).jpg",
  "farm_ (14).jpg",
  "farm_ (15).jpg",
  "farm_ (16).jpg",
  "farm_ (17).jpg",
  "farm_ (18).jpg",
  "farm_ (19).jpg",
  "farm_ (20).jpg",
  "farm_ (21).jpg",
  "farm_ (22).jpg",
  "farm_ (23).jpg",
  "farm_ (24).jpg",
  "farm_ (25).jpg",
  "farm_ (26).jpg",
  "farm_ (27).jpg",
  "farm_ (28).jpg",
  "010000000000000.jpg",
  "Beehives_and_bees_on_farm_40e7bedb.jpg",
  "Geese_near_pond_on_farm_8681da57.jpg",
  "Gemini_Generated_Image_5oi5it5oi5it5oi5.jpg",
  "Gemini_Generated_Image_dbtedxdbtedxdbte.jpg",
  "Gemini_Generated_Image_vmlqtdvmlqtdvmlq.jpg",
  "Jurassic Farm Creature Park.png",
  "Playful_cats_on_farm_1361a998.jpg",
  "Screenshot 2026-11-12 165249.png",
  "Screenshot 2026-11-12 165342.png",
  "Screenshot 2026-11-12 165415.png",
  "Screenshot 2026-11-12 165438.png",
  "Screenshot 2026-11-12 165633.png",
  "crazy last.jpg",
  "ef8cfbb9-db25-462a-a366-16a410bd7537.png"
];

let selectedLevel = 0;
let image = null;
let pieces = [];
let board = { x: 0, y: 0, w: 0, h: 0 };
let rows = 0;
let columns = 0;
let activePiece = null;
let pointerOffset = { x: 0, y: 0 };
let deviceScale = 1;
let completed = 0;
let unlockedLevel = 1;
let claimedLevels = new Set();
let pendingWinReward = null;
let winRewardClaimed = false;
let isClaimingReward = false;
let lastCanvasSize = { width: 0, height: 0 };

function loadClaimedLevels() {
  try {
    const raw = localStorage.getItem(claimedStorageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 1));
  } catch (e) {
    return new Set();
  }
}

function saveClaimedLevels() {
  try {
    localStorage.setItem(claimedStorageKey, JSON.stringify(Array.from(claimedLevels)));
  } catch (e) {}
}

function getLevelRewardInfo(levelNumber) {
  const fullReward = levelNumber * 1000;
  const isReplay = claimedLevels.has(levelNumber);
  const baseReward = isReplay ? Math.round(fullReward * 0.25) : fullReward;
  return { fullReward, baseReward, isReplay };
}

function fmtShortPts(n) {
  if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + "K";
  return String(n);
}

function showProgressWarning(message) {
  progressWarning.textContent = message;
  progressWarning.hidden = false;
}

function loadUnlockedLevel() {
  try {
    const savedLevel = localStorage.getItem(progressStorageKey);
    if (savedLevel === null) return 1;

    const parsedLevel = Number(savedLevel);
    if (Number.isInteger(parsedLevel) && parsedLevel >= 1 && parsedLevel <= assetFiles.length) {
      return parsedLevel;
    }

    localStorage.removeItem(progressStorageKey);
    showProgressWarning("Saved progress was invalid and has been reset.");
    return 1;
  } catch (error) {
    showProgressWarning("Could not read saved progress. Your unlocked levels may not persist.");
    return 1;
  }
}

function saveUnlockedLevel() {
  try {
    localStorage.setItem(progressStorageKey, String(unlockedLevel));
  } catch (error) {
    showProgressWarning("Could not save your progress. Keep this page open to continue playing.");
  }
}

function assetUrl(fileName) {
  return `assets/${encodeURIComponent(fileName)}`;
}

function levelName(fileName) {
  const name = fileName.replace(/\.[^.]+$/, "");
  if (name.startsWith("farm_")) return "Farm Adventure";
  if (name.startsWith("Gemini_Generated_Image")) return "A New World";
  if (name.startsWith("Screenshot")) return "New Adventure";
  if (name === "Jurassic Farm Creature Park") return "Jurassic Farm";
  if (name.startsWith("Beehives")) return "Bee Adventure";
  if (name.startsWith("Geese")) return "Goose Adventure";
  if (name.startsWith("Playful_cats")) return "Cat Adventure";
  return name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

function renderLevels() {
  levelsGrid.replaceChildren();

  assetFiles.forEach((fileName, index) => {
    const level = index + 1;
    const locked = level > unlockedLevel;
    const card = document.createElement("button");
    card.className = "level-card";
    card.type = "button";
    card.dataset.level = String(index);
    card.disabled = locked;
    card.classList.toggle("is-locked", locked);
    card.setAttribute(
      "aria-label",
      locked
        ? `Level ${level}, ${level + 3} pieces, locked. Complete level ${level - 1} to unlock.`
        : `Level ${level}, ${level + 3} pieces`
    );

    const thumbnail = document.createElement("img");
    thumbnail.src = assetUrl(fileName);
    thumbnail.alt = "";
    thumbnail.loading = "lazy";

    const number = document.createElement("span");
    number.className = "level-number";
    number.textContent = level.toLocaleString("en-US");

    const info = document.createElement("span");
    info.className = "level-info";
    const title = document.createElement("strong");
    title.textContent = `Level ${level.toLocaleString("en-US")}`;
    const rewardInfo = getLevelRewardInfo(level);
    const count = document.createElement("span");
    count.className = "piece-count";
    count.textContent = rewardInfo.isReplay
      ? `✓ +${fmtShortPts(rewardInfo.baseReward)} 🌾`
      : `+${fmtShortPts(rewardInfo.fullReward)} 🌾`;

    info.append(title, count);
    card.append(thumbnail, number);
    if (locked) {
      const lock = document.createElement("span");
      lock.className = "level-lock";
      lock.textContent = "🔒";
      lock.setAttribute("aria-hidden", "true");
      card.appendChild(lock);
    }
    card.appendChild(info);
    levelsGrid.appendChild(card);
  });
}

function showScreen(screen) {
  levelsScreen.hidden = screen !== levelsScreen;
  previewScreen.hidden = screen !== previewScreen;
  playScreen.hidden = screen !== playScreen;
}

function chooseLevel(index) {
  selectedLevel = index;
  const fileName = assetFiles[index];
  const levelNumber = index + 1;
  const pieceCount = index + 4;

  const rewardInfo = getLevelRewardInfo(levelNumber);
  previewLevelLabel.textContent = `Level ${levelNumber.toLocaleString("en-US")}`;
  previewTitle.textContent = levelName(fileName);
  previewDetails.textContent = rewardInfo.isReplay
    ? `${pieceCount.toLocaleString("en-US")} pieces • Replay Bonus: +${rewardInfo.baseReward.toLocaleString("en-US")} 🌾`
    : `${pieceCount.toLocaleString("en-US")} pieces • Reward: +${rewardInfo.fullReward.toLocaleString("en-US")} 🌾`;
  previewImage.alt = `Level ${levelNumber} picture`;
  previewImage.src = assetUrl(fileName);
  previewImage.onerror = () => {
    previewTitle.textContent = "Could not load image";
    playButton.disabled = true;
  };
  previewImage.onload = () => {
    playButton.disabled = false;
  };
  playButton.disabled = true;
  showScreen(previewScreen);
}

function chooseGridDimensions(count, imageRatio) {
  let best = null;

  for (let candidateRows = 1; candidateRows <= count; candidateRows++) {
    const candidateColumns = Math.ceil(count / candidateRows);
    const extraCells = candidateRows * candidateColumns - count;
    const cellRatio = imageRatio * candidateRows / candidateColumns;
    const score = extraCells * 0.4 + Math.abs(Math.log(cellRatio));

    if (!best || score < best.score) {
      best = {
        rows: candidateRows,
        columns: candidateColumns,
        extraCells,
        score
      };
    }
  }

  return best;
}

function calculateBoard() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const imageRatio = image.naturalWidth / image.naturalHeight;
  const maxWidth = width * 0.9;
  const maxHeight = height * 0.8;

  let boardWidth = maxWidth;
  let boardHeight = boardWidth / imageRatio;
  if (boardHeight > maxHeight) {
    boardHeight = maxHeight;
    boardWidth = boardHeight * imageRatio;
  }

  board = {
    x: (width - boardWidth) / 2,
    y: (height - boardHeight) / 2,
    w: boardWidth,
    h: boardHeight
  };
}

function createPieces(pieceCount) {
  const dimensions = chooseGridDimensions(
    pieceCount,
    image.naturalWidth / image.naturalHeight
  );
  rows = dimensions.rows;
  columns = dimensions.columns;

  const horizontal = Array.from({ length: rows }, () =>
    Array.from({ length: columns - 1 }, () => (Math.random() > 0.5 ? 1 : -1))
  );
  const vertical = Array.from({ length: rows - 1 }, () =>
    Array.from({ length: columns }, () => (Math.random() > 0.5 ? 1 : -1))
  );

  const allCells = Array.from({ length: rows * columns }, (_, index) => ({
    row: Math.floor(index / columns),
    col: index % columns
  }));
  const groups = [];
  const mergedCellCount = dimensions.extraCells + 1;

  groups.push(allCells.slice(0, mergedCellCount));
  allCells.slice(mergedCellCount).forEach((cell) => groups.push([cell]));

  const owner = Array.from({ length: rows }, () => Array(columns).fill(-1));
  groups.forEach((group, groupIndex) => {
    group.forEach(({ row, col }) => {
      owner[row][col] = groupIndex;
    });
  });

  const cellWidth = board.w / columns;
  const cellHeight = board.h / rows;
  const scatterRadius = Math.min(cellWidth, cellHeight);

  pieces = groups.map((group, groupIndex) => {
    const minRow = Math.min(...group.map((cell) => cell.row));
    const maxRow = Math.max(...group.map((cell) => cell.row));
    const minCol = Math.min(...group.map((cell) => cell.col));
    const maxCol = Math.max(...group.map((cell) => cell.col));
    const targetX = board.x + minCol * cellWidth;
    const targetY = board.y + minRow * cellHeight;

    const cells = group.map(({ row, col }) => ({
      row,
      col,
      localX: (col - minCol) * cellWidth,
      localY: (row - minRow) * cellHeight,
      edges: {
        top: row === 0 || owner[row - 1][col] === groupIndex
          ? 0
          : -vertical[row - 1][col],
        right: col === columns - 1 || owner[row][col + 1] === groupIndex
          ? 0
          : horizontal[row][col],
        bottom: row === rows - 1 || owner[row + 1][col] === groupIndex
          ? 0
          : vertical[row][col],
        left: col === 0 || owner[row][col - 1] === groupIndex
          ? 0
          : -horizontal[row][col - 1]
      },
      visibleEdges: {
        top: row === 0 || owner[row - 1][col] !== groupIndex,
        right: col === columns - 1 || owner[row][col + 1] !== groupIndex,
        bottom: row === rows - 1 || owner[row + 1][col] !== groupIndex,
        left: col === 0 || owner[row][col - 1] !== groupIndex
      }
    }));

    const angle = Math.random() * Math.PI * 2;
    const distance = scatterRadius * (0.22 + Math.random() * 0.2);
    const offsetX = Math.cos(angle) * distance;
    const offsetY = Math.sin(angle) * distance;

    return {
      cells,
      minRow,
      minCol,
      width: (maxCol - minCol + 1) * cellWidth,
      height: (maxRow - minRow + 1) * cellHeight,
      targetX,
      targetY,
      x: targetX + offsetX,
      y: targetY + offsetY,
      locked: false
    };
  });

  completed = 0;
  pendingWinReward = null;
  winRewardClaimed = false;
  isClaimingReward = false;
  updateProgress();
  winMessage.hidden = true;
  draw();
}

function cellPath(edges, width, height, tab) {
  const path = new Path2D();
  path.moveTo(0, 0);
  traceTop(path, width, tab, edges.top);
  traceRight(path, width, height, tab, edges.right);
  traceBottom(path, width, height, tab, edges.bottom);
  traceLeft(path, height, tab, edges.left);
  path.closePath();
  return path;
}

function traceTop(path, width, tab, edge) {
  if (!edge) return path.lineTo(width, 0);
  const y = edge > 0 ? -tab : tab;
  path.lineTo(width * 0.34, 0);
  path.bezierCurveTo(width * 0.34, y, width * 0.66, y, width * 0.66, 0);
  path.lineTo(width, 0);
}

function traceRight(path, width, height, tab, edge) {
  if (!edge) return path.lineTo(width, height);
  const x = edge > 0 ? width + tab : width - tab;
  path.lineTo(width, height * 0.34);
  path.bezierCurveTo(x, height * 0.34, x, height * 0.66, width, height * 0.66);
  path.lineTo(width, height);
}

function traceBottom(path, width, height, tab, edge) {
  if (!edge) return path.lineTo(0, height);
  const y = edge > 0 ? height + tab : height - tab;
  path.lineTo(width * 0.66, height);
  path.bezierCurveTo(width * 0.66, y, width * 0.34, y, width * 0.34, height);
  path.lineTo(0, height);
}

function traceLeft(path, height, tab, edge) {
  if (!edge) return path.lineTo(0, 0);
  const x = edge > 0 ? -tab : tab;
  path.lineTo(0, height * 0.66);
  path.bezierCurveTo(x, height * 0.66, x, height * 0.34, 0, height * 0.34);
  path.lineTo(0, 0);
}

function drawCellEdge(cell, width, height, tab) {
  const { edges, visibleEdges } = cell;
  const edgePaths = [];

  if (visibleEdges.top) {
    const path = new Path2D();
    path.moveTo(0, 0);
    traceTop(path, width, tab, edges.top);
    edgePaths.push(path);
  }
  if (visibleEdges.right) {
    const path = new Path2D();
    path.moveTo(width, 0);
    traceRight(path, width, height, tab, edges.right);
    edgePaths.push(path);
  }
  if (visibleEdges.bottom) {
    const path = new Path2D();
    path.moveTo(width, height);
    traceBottom(path, width, height, tab, edges.bottom);
    edgePaths.push(path);
  }
  if (visibleEdges.left) {
    const path = new Path2D();
    path.moveTo(0, height);
    traceLeft(path, height, tab, edges.left);
    edgePaths.push(path);
  }

  edgePaths.forEach((path) => ctx.stroke(path));
}

function draw() {
  if (!canvas.clientWidth || !canvas.clientHeight) return;

  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  ctx.fillStyle = "#f5f8fb";
  ctx.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (!image) return;

  ctx.save();
  ctx.globalAlpha = completed === pieces.length && pieces.length ? 1 : 0.2;
  ctx.drawImage(image, board.x, board.y, board.w, board.h);
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "#b9c5d2";
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 5]);
  ctx.strokeRect(board.x, board.y, board.w, board.h);
  ctx.restore();

  pieces.forEach((piece) => {
    if (piece !== activePiece) drawPiece(piece);
  });
  if (activePiece) drawPiece(activePiece);
}

function drawPiece(piece) {
  const cellWidth = board.w / columns;
  const cellHeight = board.h / rows;
  const tab = Math.min(cellWidth, cellHeight) * 0.17;

  piece.cells.forEach((cell) => {
    const x = piece.x + cell.localX;
    const y = piece.y + cell.localY;
    const path = cellPath(cell.edges, cellWidth, cellHeight, tab);

    ctx.save();
    ctx.translate(x, y);
    ctx.clip(path);
    ctx.drawImage(
      image,
      board.x - piece.targetX - cell.localX,
      board.y - piece.targetY - cell.localY,
      board.w,
      board.h
    );
    ctx.restore();

    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = piece.locked ? "#3d8b63" : "#596b7d";
    ctx.lineWidth = piece.locked ? 2 : 1.3;
    drawCellEdge(cell, cellWidth, cellHeight, tab);
    ctx.restore();
  });
}

function canvasPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * (canvas.clientWidth / rect.width),
    y: (event.clientY - rect.top) * (canvas.clientHeight / rect.height)
  };
}

function hitTest(point) {
  const cellWidth = board.w / columns;
  const cellHeight = board.h / rows;
  const tab = Math.min(cellWidth, cellHeight) * 0.17;

  for (let index = pieces.length - 1; index >= 0; index--) {
    const piece = pieces[index];
    if (piece.locked) continue;

    const hit = piece.cells.some((cell) => {
      const x = piece.x + cell.localX;
      const y = piece.y + cell.localY;
      return (
        point.x >= x - tab &&
        point.x <= x + cellWidth + tab &&
        point.y >= y - tab &&
        point.y <= y + cellHeight + tab
      );
    });
    if (hit) return piece;
  }

  return null;
}

function updateProgress() {
  const total = selectedLevel + 4;
  progressLabel.textContent =
    `${completed.toLocaleString("en-US")} / ${total.toLocaleString("en-US")}`;
}

function finishIfComplete() {
  if (!pieces.length || completed !== pieces.length) return;

  const levelNumber = selectedLevel + 1;
  const nextLevel = selectedLevel + 2;
  if (nextLevel <= assetFiles.length && nextLevel > unlockedLevel) {
    unlockedLevel = nextLevel;
    saveUnlockedLevel();
    renderLevels();
  }

  const rewardInfo = getLevelRewardInfo(levelNumber);
  pendingWinReward = {
    level: levelNumber,
    baseReward: rewardInfo.baseReward,
    isReplay: rewardInfo.isReplay
  };
  winRewardClaimed = false;
  isClaimingReward = false;

  winDetails.textContent =
    `You completed Level ${levelNumber.toLocaleString("en-US")} with ${pieces.length.toLocaleString("en-US")} pieces.`;
  winRewardBadge.textContent = rewardInfo.isReplay
    ? `Replay Bonus: +${rewardInfo.baseReward.toLocaleString("en-US")} 🌾`
    : `Reward: +${rewardInfo.baseReward.toLocaleString("en-US")} 🌾`;

  doubleRewardButton.disabled = false;
  nextLevelButton.disabled = false;
  doubleRewardButton.textContent =
    `🎬 2x Collect (+${(rewardInfo.baseReward * 2).toLocaleString("en-US")} 🌾)`;
  nextLevelButton.textContent = selectedLevel < assetFiles.length - 1
    ? `🌾 Collect +${rewardInfo.baseReward.toLocaleString("en-US")} & Next`
    : `🌾 Collect +${rewardInfo.baseReward.toLocaleString("en-US")}`;

  winMessage.hidden = false;
  draw();
}

function advanceAfterWinClaim() {
  if (selectedLevel < assetFiles.length - 1) {
    chooseLevel(selectedLevel + 1);
  } else {
    showScreen(levelsScreen);
  }
}

function requestWinClaim(is2x) {
  if (isClaimingReward || winRewardClaimed || !pendingWinReward) return;
  isClaimingReward = true;
  doubleRewardButton.disabled = true;
  nextLevelButton.disabled = true;
  if (is2x) {
    doubleRewardButton.textContent = "⏳ Loading Ad...";
  } else {
    nextLevelButton.textContent = "⏳ Collecting...";
  }

  if (window.parent && window.parent !== window) {
    window.parent.postMessage({
      type: "CRAZYFARM_PUZZLE_WIN_CLAIM",
      level: pendingWinReward.level,
      baseReward: pendingWinReward.baseReward,
      is2x: !!is2x
    }, "*");
  } else {
    winRewardClaimed = true;
    isClaimingReward = false;
    claimedLevels.add(pendingWinReward.level);
    saveClaimedLevels();
    renderLevels();
    advanceAfterWinClaim();
  }
}

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "CRAZYFARM_PUZZLE_CLAIM_RESULT") return;
  isClaimingReward = false;
  if (data.ok && pendingWinReward) {
    winRewardClaimed = true;
    claimedLevels.add(pendingWinReward.level);
    saveClaimedLevels();
    renderLevels();
    advanceAfterWinClaim();
  } else if (pendingWinReward) {
    doubleRewardButton.disabled = false;
    nextLevelButton.disabled = false;
    doubleRewardButton.textContent =
      `🎬 2x Collect (+${(pendingWinReward.baseReward * 2).toLocaleString("en-US")} 🌾)`;
    nextLevelButton.textContent = selectedLevel < assetFiles.length - 1
      ? `🌾 Collect +${pendingWinReward.baseReward.toLocaleString("en-US")} & Next`
      : `🌾 Collect +${pendingWinReward.baseReward.toLocaleString("en-US")}`;
  }
});

function startLevel() {
  playButton.disabled = true;
  playButton.textContent = "Loading...";
  pieces = [];
  lastCanvasSize = { width: 0, height: 0 };

  const nextImage = new Image();
  nextImage.onload = () => {
    image = nextImage;
    showScreen(playScreen);
    gameLevelLabel.textContent =
      `Level ${(selectedLevel + 1).toLocaleString("en-US")}`;
    requestAnimationFrame(() => {
      resizeCanvas();
      playButton.disabled = false;
      playButton.textContent = "Play Now";
    });
  };
  nextImage.onerror = () => {
    playButton.disabled = false;
    playButton.textContent = "Could not load image";
  };
  nextImage.src = assetUrl(assetFiles[selectedLevel]);
}

function resizeCanvas() {
  if (playScreen.hidden) return;

  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  deviceScale = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * deviceScale);
  canvas.height = Math.round(rect.height * deviceScale);
  ctx.setTransform(deviceScale, 0, 0, deviceScale, 0, 0);

  if (!image) return;

  if (!pieces.length) {
    lastCanvasSize = { width: rect.width, height: rect.height };
    calculateBoard();
    createPieces(selectedLevel + 4);
    return;
  }

  if (
    Math.abs(rect.width - lastCanvasSize.width) < 2 &&
    Math.abs(rect.height - lastCanvasSize.height) < 2
  ) {
    draw();
    return;
  }

  const oldBoard = { ...board };
  lastCanvasSize = { width: rect.width, height: rect.height };
  calculateBoard();
  const scaleX = oldBoard.w ? board.w / oldBoard.w : 1;
  const scaleY = oldBoard.h ? board.h / oldBoard.h : 1;
  const newCellW = board.w / columns;
  const newCellH = board.h / rows;

  pieces.forEach((piece) => {
    piece.targetX = board.x + piece.minCol * newCellW;
    piece.targetY = board.y + piece.minRow * newCellH;
    piece.width *= scaleX;
    piece.height *= scaleY;
    piece.x = piece.locked ? piece.targetX : board.x + (piece.x - oldBoard.x) * scaleX;
    piece.y = piece.locked ? piece.targetY : board.y + (piece.y - oldBoard.y) * scaleY;
    piece.cells.forEach((cell) => {
      cell.localX = (cell.col - piece.minCol) * newCellW;
      cell.localY = (cell.row - piece.minRow) * newCellH;
    });
  });
  draw();
}

levelsGrid.addEventListener("click", (event) => {
  const card = event.target.closest("[data-level]");
  if (card) chooseLevel(Number(card.dataset.level));
});

document.getElementById("backToLevels").addEventListener("click", () => {
  showScreen(levelsScreen);
});

document.getElementById("backToPreview").addEventListener("click", () => {
  if (isClaimingReward) return;
  winMessage.hidden = true;
  showScreen(previewScreen);
});

playButton.addEventListener("click", startLevel);

document.getElementById("retryButton").addEventListener("click", () => {
  if (isClaimingReward) return;
  if (image) createPieces(selectedLevel + 4);
});

doubleRewardButton.addEventListener("click", () => {
  requestWinClaim(true);
});

nextLevelButton.addEventListener("click", () => {
  requestWinClaim(false);
});

canvas.addEventListener("pointerdown", (event) => {
  if (!image || winMessage.hidden === false) return;
  const piece = hitTest(canvasPoint(event));
  if (!piece) return;

  activePiece = piece;
  pointerOffset.x = canvasPoint(event).x - piece.x;
  pointerOffset.y = canvasPoint(event).y - piece.y;
  pieces.splice(pieces.indexOf(piece), 1);
  pieces.push(piece);
  canvas.setPointerCapture(event.pointerId);
  draw();
});

canvas.addEventListener("pointermove", (event) => {
  if (!activePiece) return;

  const point = canvasPoint(event);
  activePiece.x = point.x - pointerOffset.x;
  activePiece.y = point.y - pointerOffset.y;
  draw();
});

canvas.addEventListener("pointerup", (event) => {
  if (!activePiece) return;

  const cellWidth = board.w / columns;
  const cellHeight = board.h / rows;
  const snapDistance = Math.min(cellWidth, cellHeight) * 0.13;
  const distance = Math.hypot(
    activePiece.x - activePiece.targetX,
    activePiece.y - activePiece.targetY
  );

  if (distance <= snapDistance) {
    activePiece.x = activePiece.targetX;
    activePiece.y = activePiece.targetY;
    activePiece.locked = true;
    completed += 1;
    updateProgress();
  }

  if (canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
  activePiece = null;
  finishIfComplete();
  draw();
});

canvas.addEventListener("pointercancel", () => {
  activePiece = null;
  draw();
});

window.addEventListener("resize", resizeCanvas);

unlockedLevel = loadUnlockedLevel();
claimedLevels = loadClaimedLevels();
renderLevels();
