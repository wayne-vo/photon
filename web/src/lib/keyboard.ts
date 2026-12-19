// On-screen keyboard (iPhone/iPad, Android).
//
// iOS does not shrink the layout when the keyboard opens: it shifts the whole page up to keep the focused field
// in view – even when the field sits at the very top and the window itself cannot scroll (html.pane-page). The
// header then leaves the screen. Instead, full-height pages pin the window to the top and shrink their panes to
// the space above the keyboard:
//   --vvh       height of the visible area (visual viewport), set while the keyboard is open
//   html.kb-open  keyboard is open (tab bar hidden, .mail-root and .kb-fit overlays sized to --vvh, see index.css)

const OPEN_MIN = 120; // px the visible area must lose before it counts as a keyboard (not the URL bar)

export function installKeyboard(): void {
  const vv = window.visualViewport;
  if (!vv || !matchMedia("(pointer: coarse)").matches) return;
  const root = document.documentElement;
  let full = window.innerHeight;
  let frame = 0;

  const typing = () => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
    if (el.tagName !== "INPUT") return false;
    const type = (el as HTMLInputElement).type;
    return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(type);
  };

  const update = () => {
    frame = 0;
    // Without a keyboard the visible area equals the window: remember that as the full height (rotation too).
    if (!typing()) full = Math.max(window.innerHeight, vv.height);
    const open = typing() && full - vv.height > OPEN_MIN;
    root.classList.toggle("kb-open", open);
    if (open) root.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
    else root.style.removeProperty("--vvh");
    // Pane pages and full-screen sheets (.kb-fit) never scroll as a whole: undo the shift iOS applied to show
    // the field – they fit themselves to the space above the keyboard instead.
    const pinned = root.classList.contains("pane-page") || !!document.activeElement?.closest(".kb-fit");
    if (pinned && (window.scrollY !== 0 || vv.offsetTop !== 0)) window.scrollTo(0, 0);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  vv.addEventListener("resize", schedule);
  vv.addEventListener("scroll", schedule);
  window.addEventListener("scroll", schedule, { passive: true });
  document.addEventListener("focusin", schedule);
  // Keyboard closing: iOS sends the viewport resize late, focusout comes first.
  document.addEventListener("focusout", () => setTimeout(schedule, 50));
  window.addEventListener("orientationchange", () => {
    full = 0;
    setTimeout(schedule, 300);
  });
}
