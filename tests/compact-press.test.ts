import { afterEach, expect, it, vi } from 'vitest';
import { bindCompactInactiveAction } from '../src/composer/compactInteractions.js';
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
class Click extends Event { constructor(readonly detail: number) { super('click', { cancelable: true }); } }
function fixture(minIntervalMs = 0) {
 vi.stubGlobal('window', { PointerEvent: Event }); vi.stubGlobal('MouseEvent', Click);
 let compact = true; const target = new EventTarget(), action = vi.fn();
 const consume = bindCompactInactiveAction(target as HTMLElement, { matches: () => compact } as unknown as HTMLFormElement, action, { minIntervalMs });
 return { action, consume, press: () => target.dispatchEvent(new Event('pointerdown', { cancelable: true })), expand: () => { compact = false; } };
}
it('a swallowed compact click cannot suppress the next independent expanded-mode gesture', () => {
 const f = fixture(); f.press(); expect(f.action).toHaveBeenCalledOnce();
 // View transitions and touch cancellation can omit this gesture's click.
 f.expand(); f.press(); expect(f.consume(new Click(1))).toBe(false); expect(f.action).toHaveBeenCalledOnce();
});
it('a throttled second compact press also consumes its click instead of invoking fallback twice', () => {
 const now = vi.spyOn(Date, 'now').mockReturnValue(1000), f = fixture(700);
 f.press(); expect(f.consume(new Click(1))).toBe(true);
 now.mockReturnValue(1100); f.press(); expect(f.consume(new Click(1))).toBe(true); expect(f.action).toHaveBeenCalledOnce();
});
it('still suppresses its matching compact click and never suppresses keyboard activation', () => {
 const f = fixture(); f.press(); expect(f.consume(new Click(1))).toBe(true); expect(f.consume(new Click(1))).toBe(false);
 f.press(); expect(f.consume(new Click(0))).toBe(false); expect(f.action).toHaveBeenCalledTimes(2);
});
