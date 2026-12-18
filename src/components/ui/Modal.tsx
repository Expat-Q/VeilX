"use client";

import React, { useEffect } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children: React.ReactNode;
  className?: string;
  maxWidth?: "sm" | "md" | "lg" | "xl";
  inline?: boolean;
  centerOnMobile?: boolean;
}

export function Modal({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  className,
  maxWidth = "md",
  inline = false,
  centerOnMobile = false,
}: ModalProps) {
  useEffect(() => {
    if (inline) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (isOpen) {
      document.body.style.overflow = "hidden";
      window.addEventListener("keydown", handleKeyDown);
    }
    return () => {
      document.body.style.overflow = "unset";
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose, inline]);

  if (!isOpen) return null;

  const maxWidthClasses = {
    sm: "max-w-sm",
    md: "max-w-md",
    lg: "max-w-lg",
    xl: "max-w-xl",
  };

  if (inline) {
    return (
      <div
        className={cn(
          "w-full bg-white border border-butter-300 rounded-2xl shadow-subtle p-4 sm:p-7 text-left",
          className
        )}
      >
        {(title || subtitle) && (
          <div className="mb-5">
            {title && <h3 className="text-lg font-bold text-brown-950">{title}</h3>}
            {subtitle && <p className="text-xs font-medium text-brown-500 mt-0.5">{subtitle}</p>}
          </div>
        )}
        <div>{children}</div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "fixed inset-0 z-50 flex justify-center sm:items-center sm:p-6",
        centerOnMobile ? "items-center p-4" : "items-end p-0"
      )}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-brown-950/60 backdrop-blur-sm transition-opacity duration-200"
        onClick={onClose}
      />

      {/* Modal Card (Centered or bottom sheet on mobile, centered card on sm+) */}
      <div
        className={cn(
          "relative w-full bg-white border border-butter-300 sm:rounded-[32px] shadow-modal z-10 text-left flex flex-col max-h-[92dvh] sm:max-h-[88vh] overflow-hidden",
          centerOnMobile ? "rounded-[32px]" : "rounded-t-3xl rounded-b-none",
          maxWidthClasses[maxWidth],
          className
        )}
      >
        {/* Sticky Header */}
        <div className="shrink-0 flex items-start justify-between gap-4 px-5 pt-5 pb-3 sm:px-7 sm:pt-7 sm:pb-4 border-b border-butter-200/70 sm:border-b-0">
          <div className="min-w-0">
            {title && <h3 className="text-lg font-bold text-brown-950 leading-snug">{title}</h3>}
            {subtitle && <p className="text-xs font-medium text-brown-500 mt-0.5 leading-snug">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-brown-400 hover:text-brown-800 hover:bg-butter-100 transition-all focus:outline-none shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 pt-3 pb-7 sm:px-7 sm:pt-0 sm:pb-7">
          {children}
        </div>
      </div>
    </div>
  );
}
