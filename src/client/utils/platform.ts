// Unit tests load this outside a browser, where there is no window
const IN_BROWSER = typeof window !== 'undefined';

export const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
export const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';
export const ALT_KEY = IS_MAC ? '⌥' : 'Alt+';
/** Enter writes a newline here; sending and saving are done with the on-screen buttons. */
export const IS_TOUCH = IN_BROWSER && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
/** Finger-first devices: phones and tablets, not a laptop that happens to have a touchscreen. */
export const IS_COARSE_POINTER = IN_BROWSER && window.matchMedia('(pointer: coarse)').matches;
