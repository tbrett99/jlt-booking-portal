import { useLayoutEffect, type RefObject } from "react";

interface PortalNavigationDrawerOptions {
  open: boolean;
  onClose: () => void;
  sidebarRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  openerRef: RefObject<HTMLButtonElement | null>;
  closeButtonRef: RefObject<HTMLButtonElement | null>;
}

const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Presentation-only phone drawer. Never changes desktop collapse preferences. */
export function usePortalNavigationDrawer({
  open, onClose, sidebarRef, contentRef, openerRef, closeButtonRef,
}: PortalNavigationDrawerOptions) {
  useLayoutEffect(() => {
    const sidebar = sidebarRef.current;
    if (!sidebar) return;
    const media = window.matchMedia?.("(min-width: 1024px)");
    const isDesktop = () => media ? media.matches : window.innerWidth >= 1024;
    const previousInert = sidebar.hasAttribute("inert");
    const previousHidden = sidebar.getAttribute("aria-hidden");
    const syncSidebar = () => {
      const closedPhone = !open && !isDesktop();
      sidebar.toggleAttribute("inert", closedPhone);
      if (closedPhone) sidebar.setAttribute("aria-hidden", "true");
      else sidebar.removeAttribute("aria-hidden");
      if (open && isDesktop()) onClose();
    };
    syncSidebar();
    media?.addEventListener("change", syncSidebar);
    window.addEventListener("resize", syncSidebar);

    const content = contentRef.current;
    const modalOpen = open && !isDesktop();
    const previousContentInert = content?.hasAttribute("inert") ?? false;
    const previousOverflow = document.body.style.overflow;
    const returnFocus = openerRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const focusable = () => Array.from(sidebar.querySelectorAll<HTMLElement>(focusableSelector)).filter(node => {
      const style = window.getComputedStyle(node);
      return node.tabIndex >= 0 && !node.closest('[inert], [hidden], [aria-hidden="true"]') && style.display !== "none" && style.visibility !== "hidden";
    });
    const focusFirst = () => (closeButtonRef.current ?? focusable()[0] ?? sidebar).focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "Tab") {
        const controls = focusable();
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first) {
          event.preventDefault();
          sidebar.focus();
        } else if (event.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && !sidebar.contains(event.target)) focusFirst();
    };
    if (modalOpen) {
      content?.setAttribute("inert", "");
      document.body.style.overflow = "hidden";
      focusFirst();
      document.addEventListener("keydown", onKeyDown);
      document.addEventListener("focusin", onFocusIn);
    }
    return () => {
      media?.removeEventListener("change", syncSidebar);
      window.removeEventListener("resize", syncSidebar);
      sidebar.toggleAttribute("inert", previousInert);
      if (previousHidden === null) sidebar.removeAttribute("aria-hidden");
      else sidebar.setAttribute("aria-hidden", previousHidden);
      if (modalOpen) {
        document.removeEventListener("keydown", onKeyDown);
        document.removeEventListener("focusin", onFocusIn);
        content?.toggleAttribute("inert", previousContentInert);
        document.body.style.overflow = previousOverflow;
        if (returnFocus?.isConnected) returnFocus.focus();
        // React may restore the previously focused close control at the end of
        // this commit. Restore again afterwards, but never steal a reopened
        // drawer's focus or focus a disconnected opener after unmount.
        queueMicrotask(() => {
          if (returnFocus?.isConnected && (!sidebar.isConnected || sidebar.hasAttribute("inert") || isDesktop())) {
            returnFocus.focus();
          }
        });
      }
    };
  }, [open, onClose, sidebarRef, contentRef, openerRef, closeButtonRef]);
}
