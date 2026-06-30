/**
 * RobotPattern.jsx
 * Shows one robot's SSL standard team pattern by slicing the 4x4 sprite
 * (public/standard2010_16.png). Patterns are row-major starting at ID 0
 * (left-to-right, then down).
 */

const COLS = 4;
const ROWS = 4;

export function RobotPattern({ id, size = 22 }) {
  const inRange = id >= 0 && id < COLS * ROWS;
  const col = id % COLS;
  const row = Math.floor(id / COLS);

  const style = {
    width: size,
    height: size,
    backgroundImage: inRange ? "url(/standard2010_16.png)" : "none",
    backgroundSize: `${COLS * 100}% ${ROWS * 100}%`,
    backgroundPosition: `${(col / (COLS - 1)) * 100}% ${(row / (ROWS - 1)) * 100}%`,
  };

  return <span className="pattern" style={style} aria-label={`robot ${id} pattern`} />;
}
