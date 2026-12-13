import { useEffect, useId, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/**
 * 统一的对话框可访问性：
 * - 打开时把焦点移入弹框内部
 * - Tab / Shift+Tab 焦点陷阱
 * - Escape 关闭
 * - 关闭后把焦点还给触发元素
 */
export function useModalA11y(onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const panel = panelRef.current;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!panel) return;

    const collectFocusable = (): HTMLElement[] =>
      Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );

    const initial = collectFocusable()[0];
    if (initial) {
      initial.focus({ preventScroll: true });
    } else {
      panel.setAttribute("tabindex", "-1");
      panel.focus({ preventScroll: true });
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = collectFocusable();
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (active === first || !active || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !active || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    // 监听挂在 document 上：点标题之类的不可聚焦区域后 activeElement 会落到 body，
    // 挂在 panel 上时 keydown 根本冒泡不到，Escape 就失效了
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      // 触发元素可能已随导航卸载，focus 到已脱离文档的节点会把焦点丢给 body
      if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
    };
  }, []);

  return { panelRef, titleId };
}
