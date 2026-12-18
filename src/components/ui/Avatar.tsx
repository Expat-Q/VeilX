"use client";

import React, { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export interface AvatarProps {
  src?: string | null;
  name?: string;
  size?: "sm" | "md" | "lg" | "xl";
  className?: string;
}

export function Avatar({ src, name, size = "md", className }: AvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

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

  const normalizedSrc =
    src && src.includes("unavatar.io") && !src.includes("fallback=")
      ? `${src}${src.includes("?") ? "&" : "?"}fallback=false`
      : src;

  return (
    <div
      className={cn(
        "relative rounded-full flex items-center justify-center font-bold bg-butter-200 text-brown-900 border border-butter-300 overflow-hidden select-none shrink-0",
        sizeClasses[size],
        className
      )}
    >
      {normalizedSrc && !imgFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={normalizedSrc}
          alt={name || "User"}
          className="w-full h-full object-cover"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span>{getInitials(name)}</span>
      )}
    </div>
  );
}
