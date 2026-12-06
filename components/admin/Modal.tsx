"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Fenêtre modale rendue dans `document.body`.
 *
 * Indispensable ici : la carte qui contient le bouton déclencheur porte
 * `overflow: hidden` et une animation sur `transform`, ce qui crée un bloc
 * conteneur et rognait la modale (position: fixed relative à la carte).
 * Le portail la sort de l'arbre, elle se centre donc bien sur l'écran.
 */
export function Modal({
  children,
  onClose,
  maxWidth = "max-w-lg",
  dismissable = true,
}: {
  children: ReactNode;
  onClose: () => void;
  maxWidth?: string;
  dismissable?: boolean;
}) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissable) onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, dismissable]);

  if (!mounted) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-4"
      onClick={() => dismissable && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={`card w-full ${maxWidth} max-h-[90vh] overflow-y-auto p-5 space-y-4 shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
