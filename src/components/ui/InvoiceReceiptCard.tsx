"use client";

import React, { useState } from "react";
import { Download, ShieldCheck, Check, ExternalLink, Receipt, Clock } from "lucide-react";
import { Button } from "./Button";
import { truncateAddress, getZcashExplorerUrl } from "@/lib/utils";

export interface InvoiceReceiptCardProps {
  type: "tip" | "request" | "paylink";
  recipientUsername: string;
  recipientName?: string;
  amountZec: number | string;
  amountUsd?: string;
  txid?: string;
  escrowAddress?: string;
  memo?: string;
  date?: Date;
  isAnonymous?: boolean;
  payerUsername?: string;
}

export function InvoiceReceiptCard({
  type,
  recipientUsername,
  recipientName,
  amountZec,
  amountUsd,
  txid,
  escrowAddress,
  memo,
  date = new Date(),
  isAnonymous,
  payerUsername,
}: InvoiceReceiptCardProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [downloadSuccess, setDownloadSuccess] = useState(false);

  const cleanHandle = recipientUsername.replace("@", "");
  const formattedDate = date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const receiptId = txid
    ? `VLX-${txid.slice(0, 8).toUpperCase()}`
    : `VLX-${Date.now().toString(36).toUpperCase()}`;

  const typeLabel =
    type === "tip"
      ? "Shielded Tip"
      : type === "request"
      ? "Payment Request"
      : "PayLink Payment";

  /**
   * Generates a crisp, standard portrait payment receipt PNG (760x1040)
   */
  const handleDownload = () => {
    setIsGenerating(true);

    try {
      const W = 760;
      const H = 1040;
      const canvas = document.createElement("canvas");
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext("2d");

      if (!ctx) {
        throw new Error("Could not initialize canvas context");
      }

      // 1. Subtle warm canvas backdrop
      ctx.fillStyle = "#F5EFE2";
      ctx.fillRect(0, 0, W, H);

      // 2. Main Receipt Card (Portrait, generous margins)
      const cardX = 48;
      const cardY = 48;
      const cardW = W - 96;
      const cardH = H - 96;

      ctx.save();
      ctx.shadowColor = "rgba(30, 19, 21, 0.08)";
      ctx.shadowBlur = 28;
      ctx.shadowOffsetY = 10;
      ctx.fillStyle = "#FFFFFF";
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 28);
      ctx.fill();
      ctx.restore();

      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#E8DEC8";
      ctx.beginPath();
      ctx.roundRect(cardX, cardY, cardW, cardH, 28);
      ctx.stroke();

      const padX = cardX + 48;
      const rightX = cardX + cardW - 48;

      // 3. Top Brand Row (VeilX + Confirmed Pill)
      ctx.fillStyle = "#1E1315";
      ctx.font = "800 30px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("VeilX", padX, cardY + 66);

      // Status Pill (Top Right)
      const badgeW = 136;
      const badgeH = 34;
      ctx.fillStyle = "#ECFDF5";
      ctx.beginPath();
      ctx.roundRect(rightX - badgeW, cardY + 38, badgeW, badgeH, 17);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#A7F3D0";
      ctx.stroke();

      ctx.fillStyle = "#047857";
      ctx.font = "700 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("✓  Confirmed", rightX - badgeW / 2, cardY + 60);

      // Receipt # and Date
      ctx.textAlign = "left";
      ctx.fillStyle = "#8C767B";
      ctx.font = "500 13px monospace";
      ctx.fillText(`#${receiptId}  ·  ${formattedDate}`, padX, cardY + 96);

      // Hairline Divider
      ctx.strokeStyle = "#F0E8D8";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(padX, cardY + 124);
      ctx.lineTo(rightX, cardY + 124);
      ctx.stroke();

      // 4. Centered Hero Amount Section
      ctx.textAlign = "center";
      const centerX = W / 2;

      ctx.fillStyle = "#8C767B";
      ctx.font = "700 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.fillText(typeLabel.toUpperCase(), centerX, cardY + 174);

      ctx.fillStyle = "#1E1315";
      ctx.font = "800 54px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.fillText(`${amountZec} ZEC`, centerX, cardY + 240);

      if (amountUsd) {
        ctx.fillStyle = "#059669";
        ctx.font = "600 20px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(`≈ ${amountUsd} USD`, centerX, cardY + 278);
      }

      // Dashed Receipt Tear-Line Divider
      ctx.save();
      ctx.strokeStyle = "#E4D9C3";
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 7]);
      ctx.beginPath();
      ctx.moveTo(padX, cardY + 324);
      ctx.lineTo(rightX, cardY + 324);
      ctx.stroke();
      ctx.restore();

      // 5. Clean Single-Column Key-Value Rows
      const rows: Array<{ label: string; value: string; italic?: boolean }> = [
        {
          label: "Recipient",
          value: recipientName ? `@${cleanHandle} (${recipientName})` : `@${cleanHandle}`,
        },
        {
          label: "From",
          value: isAnonymous ? "Anonymous" : `@${payerUsername || "Supporter"}`,
        },
      ];

      if (memo?.trim()) {
        rows.push({
          label: "Note",
          value: `"${memo.trim().slice(0, 42)}"`,
          italic: true,
        });
      }

      rows.push(
        { label: "Network", value: "Zcash Mainnet (Shielded)" },
        { label: "Network Fee", value: "0.0001 ZEC" }
      );

      let rowY = cardY + 382;
      const rowGap = 56;

      for (const row of rows) {
        ctx.textAlign = "left";
        ctx.fillStyle = "#7D686D";
        ctx.font = "500 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(row.label, padX, rowY);

        ctx.textAlign = "right";
        ctx.fillStyle = "#1E1315";
        ctx.font = row.italic
          ? "italic 500 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
          : "700 16px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
        ctx.fillText(row.value, rightX, rowY);

        rowY += rowGap;
      }

      // 6. Dedicated Full-Width Transaction Hash Box (Zero Overlap!)
      const txBoxY = cardY + cardH - 210;
      const txBoxH = 104;
      ctx.fillStyle = "#FAF6EE";
      ctx.beginPath();
      ctx.roundRect(padX, txBoxY, rightX - padX, txBoxH, 16);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#EAE0CA";
      ctx.stroke();

      ctx.textAlign = "left";
      ctx.fillStyle = "#7D686D";
      ctx.font = "700 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.fillText("TRANSACTION ID", padX + 20, txBoxY + 30);

      ctx.fillStyle = "#1E1315";
      ctx.font = "500 14px monospace";
      const displayTxid = txid || "Pending on-chain confirmation";
      if (displayTxid.length > 36) {
        ctx.fillText(displayTxid.slice(0, 32), padX + 20, txBoxY + 58);
        ctx.fillText(displayTxid.slice(32), padX + 20, txBoxY + 82);
      } else {
        ctx.fillText(displayTxid, padX + 20, txBoxY + 66);
      }

      // 7. Minimal, Clean Footer
      ctx.textAlign = "center";
      ctx.fillStyle = "#967E85";
      ctx.font = "500 13px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
      ctx.fillText("Private Zcash Payment  ·  veilxapp.xyz", centerX, cardY + cardH - 44);

      // 8. Trigger Download
      const dataUrl = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.download = `veilx-receipt-${cleanHandle}-${Date.now().toString().slice(-6)}.png`;
      link.href = dataUrl;
      link.click();

      setDownloadSuccess(true);
      setTimeout(() => setDownloadSuccess(false), 3000);
    } catch (err) {
      console.error("Receipt generation failed:", err);
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="p-4 bg-gradient-to-b from-butter-50 to-white rounded-2xl border border-butter-300 text-left space-y-3.5 shadow-subtle animate-in fade-in">
      {/* Receipt Header Badge */}
      <div className="flex items-center justify-between pb-2 border-b border-butter-200">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-brown-900 text-white flex items-center justify-center">
            <Receipt className="w-4 h-4 text-butter-200" />
          </div>
          <div>
            <span className="text-[10px] uppercase font-bold text-brown-500 tracking-wider block">
              Payment Receipt
            </span>
            <span className="text-xs font-mono font-bold text-brown-950">
              #{receiptId}
            </span>
          </div>
        </div>

        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100/80 border border-emerald-300 px-2 py-0.5 rounded-full">
          <ShieldCheck className="w-3 h-3 text-emerald-600" />
          Confirmed & Secured
        </span>
      </div>

      {/* Recipient & Amount Preview */}
      <div className="flex items-center justify-between">
        <div>
          <span className="text-[11px] text-brown-500 block">Recipient</span>
          <span className="text-sm font-bold text-brown-950">
            @{cleanHandle}
          </span>
        </div>
        <div className="text-right">
          <span className="text-[11px] text-brown-500 block">Amount</span>
          <span className="text-base font-mono font-extrabold text-brown-950 block">
            {amountZec} ZEC
          </span>
          {amountUsd && (
            <span className="text-[10px] text-emerald-700 font-bold block">
              ≈ {amountUsd} USD
            </span>
          )}
        </div>
      </div>

      {/* Proof / TxID Preview */}
      {txid && (
        <div className="p-2.5 bg-butter-50/70 rounded-xl border border-butter-200 font-mono text-[11px] text-brown-700 flex items-center justify-between gap-2">
          <span className="truncate">Tx: {truncateAddress(txid, 14, 10)}</span>
          <a
            href={getZcashExplorerUrl(txid)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-brown-500 hover:text-brown-900 transition-colors shrink-0"
            title="Verify on Zcash Block Explorer"
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}

      {/* Download Action Button */}
      <Button
        type="button"
        onClick={handleDownload}
        variant="primary"
        className="w-full h-10 text-xs font-bold gap-2 shadow-subtle"
        isLoading={isGenerating}
      >
        {downloadSuccess ? (
          <>
            <Check className="w-4 h-4 text-emerald-300" />
            <span>Receipt Downloaded!</span>
          </>
        ) : (
          <>
            <Download className="w-4 h-4" />
            <span>Download Invoice Receipt (PNG)</span>
          </>
        )}
      </Button>
    </div>
  );
}
