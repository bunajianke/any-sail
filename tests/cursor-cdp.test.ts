import { describe, expect, it } from 'vitest';
import { buildCursorPath, buildWheelDeltas } from '@/core/browser/cdp';

describe('Virtual cursor trajectory & CDP wheel interpolation', () => {
  it('builds a smooth ease-out curved path ending on the exact target coordinates', () => {
    const path = buildCursorPath({ x: 100, y: 100 }, { x: 600, y: 400 }, 5);
    expect(path).toHaveLength(5);
    expect(path[path.length - 1]).toEqual({ x: 600, y: 400 });

    // Early step covers more progress than last step (ease-out deceleration)
    const firstJump = Math.hypot(path[0].x - 100, path[0].y - 100);
    const lastJump = Math.hypot(
      path[4].x - path[3].x,
      path[4].y - path[3].y
    );
    expect(firstJump).toBeGreaterThan(lastJump);
  });

  it('handles very short moves without unnecessary extra steps', () => {
    const path = buildCursorPath({ x: 200, y: 200 }, { x: 202, y: 201 }, 5);
    expect(path).toEqual([{ x: 202, y: 201 }]);
  });

  it('splits wheel deltas into smooth chunks summing exactly to the target delta', () => {
    const down = buildWheelDeltas(640, 4);
    expect(down).toHaveLength(4);
    expect(down.reduce((a, b) => a + b, 0)).toBe(640);
    expect(down.every((d) => d > 0)).toBe(true);

    const up = buildWheelDeltas(-520, 4);
    expect(up).toHaveLength(4);
    expect(up.reduce((a, b) => a + b, 0)).toBe(-520);
    expect(up.every((d) => d < 0)).toBe(true);
  });
});
