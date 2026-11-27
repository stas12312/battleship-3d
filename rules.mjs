export const SIZE = 10;
export const CARRIER_LENGTH = 4;
export const FLEET = [CARRIER_LENGTH, 3, 3, 2, 2, 2, 1, 1, 1, 1];
export const weaponForLength = length => length === CARRIER_LENGTH ? 'airstrike'
  : length >= 3 ? 'rocket' : length === 2 ? 'torpedo' : 'cannon';
export const LETTERS = 'ABCDEFGHIJ';
export const coordinate = ({ x, z }) => LETTERS[x] + (z + 1);
export const key = (x, z) => z * SIZE + x;
export const inside = (x, z) => x >= 0 && z >= 0 && x < SIZE && z < SIZE;
const pick = items => items[Math.floor(Math.random() * items.length)];
function neighborhood({ x, z }) {
  const cells = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (inside(x + dx, z + dz)) cells.push({ x: x + dx, z: z + dz });
    }
  }
  return cells;
}

export const emptyBoard = () => ({ ships: [], occupied: new Map(), shots: new Map() });
export const shipCells = ({ x, z }, length, horizontal) =>
  Array.from({ length }, (_, i) => ({ x: x + (horizontal ? i : 0), z: z + (horizontal ? 0 : i) }));

export function canPlace(board, cells, movingShip) {
  return cells.length > 0 && cells.every(cell => inside(cell.x, cell.z) &&
    neighborhood(cell).every(({ x, z }) => {
      const occupant = board.occupied.get(key(x, z));
      return !occupant || occupant === movingShip;
    }));
}

export function placeShip(board, cells, horizontal) {
  if (cells.length !== FLEET[board.ships.length] || !canPlace(board, cells)) return;
  const ship = { cells, horizontal, weapon: weaponForLength(cells.length), hits: 0 };
  board.ships.push(ship);
  for (const cell of cells) board.occupied.set(key(cell.x, cell.z), ship);
  return ship;
}

export function removeLastShip(board) {
  const ship = board.ships.pop();
  if (ship) for (const { x, z } of ship.cells) board.occupied.delete(key(x, z));
  return ship;
}

export function moveShip(board, ship, cells, horizontal) {
  if (!board.ships.includes(ship) || cells.length !== ship.cells.length ||
      !canPlace(board, cells, ship)) return false;
  for (const { x, z } of ship.cells) board.occupied.delete(key(x, z));
  ship.cells = cells;
  ship.horizontal = horizontal;
  for (const { x, z } of cells) board.occupied.set(key(x, z), ship);
  return true;
}

export function createBoard() {
  const board = emptyBoard();
  for (const length of FLEET) {
    const options = [];
    for (const horizontal of [true, false]) {
      for (let z = 0; z < SIZE; z++) {
        for (let x = 0; x < SIZE; x++) {
          const cells = shipCells({ x, z }, length, horizontal);
          if (canPlace(board, cells)) {
            options.push({ horizontal, cells });
          }
        }
      }
    }
    if (!options.length) return createBoard();
    const { cells, horizontal } = pick(options);
    placeShip(board, cells, horizontal);
  }
  return board;
}

export const afloat = board => board.ships.filter(ship => ship.hits < ship.cells.length);

export const firingShip = board => pick(afloat(board));

export function strike(board, { x, z }) {
  const id = key(x, z);
  const ship = board.occupied.get(id);
  board.shots.set(id, Boolean(ship));
  if (ship) ship.hits++;
  const sunk = Boolean(ship && ship.hits === ship.cells.length);
  const revealed = [];
  if (sunk) {
    for (const part of ship.cells) {
      for (const cell of neighborhood(part)) {
        const neighbor = key(cell.x, cell.z);
        if (board.occupied.has(neighbor) || board.shots.has(neighbor)) continue;
        board.shots.set(neighbor, false);
        revealed.push(cell);
      }
    }
  }
  return { hit: Boolean(ship), sunk, ship, revealed };
}

export function botTarget(board, pendingHits) {
  const available = ({ x, z }) => inside(x, z) && !board.shots.has(key(x, z));
  const adjacent = pendingHits.flatMap(({ x, z }) => [
    { x: x - 1, z }, { x: x + 1, z }, { x, z: z - 1 }, { x, z: z + 1 }
  ]).filter(available);
  const aligned = adjacent.filter(({ x, z }) => pendingHits.length > 1 && (
    pendingHits.every(hit => hit.x === x) || pendingHits.every(hit => hit.z === z)
  ));
  if (aligned.length || adjacent.length) return pick(aligned.length ? aligned : adjacent);
  const remaining = Array.from({ length: SIZE ** 2 }, (_, i) => ({
    x: i % SIZE, z: Math.floor(i / SIZE)
  })).filter(available);
  return pick(remaining);
}
