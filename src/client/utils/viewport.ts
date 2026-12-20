/**
 * Keep the app inside the part of the screen an on-screen keyboard leaves visible.
 *
 * Chrome and Firefox on Android shrink the layout above the keyboard, as index.html asks
 * with interactive-widget. Safari ignores that: the keyboard covers the bottom of the
 * layout, and Safari scrolls the page only as far as the caret, leaving the composer's
 * controls underneath. While the keyboard covers the layout, --app-height sizes the app
 * to the visible part instead, and the scroll is put back so the app starts at the top.
 */
export function fitAppAboveKeyboard(): () => void {
    const viewport = window.visualViewport;
    if (!viewport) return () => {};
    const root = document.documentElement;

    const fit = () => {
        // A pinch zoom shrinks the visual viewport too, and must not squeeze the app.
        if (viewport.scale > 1.01) return;
        // The root's clientHeight is the layout viewport, whatever height the root has.
        if (root.clientHeight - viewport.height > 1) {
            root.style.setProperty('--app-height', `${viewport.height}px`);
        } else {
            root.style.removeProperty('--app-height');
        }
        if (window.scrollY !== 0 || viewport.offsetTop !== 0) window.scrollTo(0, 0);
    };

    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
        viewport.removeEventListener('resize', fit);
        viewport.removeEventListener('scroll', fit);
        root.style.removeProperty('--app-height');
    };
}
