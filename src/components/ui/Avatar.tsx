"use client";

import React, { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface AvatarProps {
  src?: string | null;
  name?: string;
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
}

export function Avatar({ src, name, size = "md", className }: AvatarProps) {
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  const normalizedSrc =
    src && src.includes("unavatar.io") && !src.includes("fallback=")
      ? `${src}${src.includes("?") ? "&" : "?"}fallback=false`
      : src;

  useEffect(() => {
    setImgFailed(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    } else {
      setImgLoaded(false);
    }
  }, [normalizedSrc]);

  const sizeClasses = {
    sm: "w-8 h-8 text-xs",
    md: "w-10 h-10 text-sm",
    lg: "w-12 h-12 text-base",
    xl: "w-16 h-16 text-lg",
  };

  const getInitials = (n?: string) => {
    const cleaned = (n || "").replace(/^@+/, "").trim();
    if (!cleaned) return "?";
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return cleaned.slice(0, 2).toUpperCase();
  };

  return (
    <div
      className={cn(
        "relative rounded-full flex items-center justify-center font-bold bg-butter-200 text-brown-900 border border-butter-300 overflow-hidden select-none shrink-0",
        sizeClasses[size],
        className
      )}
    >
      {/* Always render crisp initials underneath while remote avatar loads or if it fails */}
      <span>{getInitials(name)}</span>
      {normalizedSrc && !imgFailed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={imgRef}
          src={normalizedSrc}
          alt={name || "User"}
          className={cn(
            "absolute inset-0 w-full h-full object-cover transition-opacity duration-150",
            imgLoaded ? "opacity-100" : "opacity-0"
          )}
          onLoad={() => setImgLoaded(true)}
          onError={() => setImgFailed(true)}
        />
      )}
    </div>
  );
}
