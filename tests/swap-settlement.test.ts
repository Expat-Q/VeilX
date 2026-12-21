(process.env as any).NODE_ENV = "test";
process.env.ESCROW_PLATFORM_TRANSPARENT_KEY =
  process.env.ESCROW_PLATFORM_TRANSPARENT_KEY ||
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import assert from "assert";
import { NextRequest } from "next/server";
import { swapService } from "../src/lib/swap-service";
import { POST as postQuote } from "../src/app/api/swaps/quote/route";
import { POST as postSettle } from "../src/app/api/swaps/[id]/settle/route";
import { GET as getStatus } from "../src/app/api/swaps/[id]/status/route";

let passed = 0;
let total = 0;

async function runTest(name: string, fn: () => Promise<void>) {
  total++;
  try {
    await fn();
    console.log(`✅ [PASS] ${name}`);
    passed++;
    return true;
  } catch (error: any) {
    console.error(`❌ [FAIL] ${name}`);
    console.error(`   Error: ${error.message}\n`);
    return false;
  }
}

async function main() {
  console.log("\n==========================================================================");
  console.log("  VeilX — SideShift Retirement & Swap Security Verification Suite");
  console.log("==========================================================================\n");

  await runTest("1. F05: createSwapOrder rejects SideShift & fallback EVM deposits with SIDESHIFT_RETIRED", async () => {
    await assert.rejects(
      async () => {
        await swapService.createSwapOrder({
          fromTokenId: "usdc-base",
          zecAmount: 0.25,
          targetZecAddress: "tmLPctKo9j49rtCSKpwEBpLBeykiTGomGQs",
        });
      },
      (err: any) => err?.message?.includes("SIDESHIFT_RETIRED")
    );
  });

  await runTest("2. F06: settleOrder blocks unverified zecTxid spoofing", async () => {
    await assert.rejects(
      async () => {
        await swapService.settleOrder("unlinked_order_123", { zecTxid: "fake_non_0x_txid" });
      },
      (err: any) => err?.message?.includes("SIDESHIFT_RETIRED")
    );
  });

  await runTest("3. M03: updateStatus never fabricates synthetic SwapOrders", async () => {
    assert.throws(
      () => swapService.updateStatus("nonexistent_order", "SETTLED", "fake"),
      (err: any) => err?.message?.includes("SIDESHIFT_RETIRED")
    );
  });

  await runTest("4. API Routes: /api/swaps/* return HTTP 410 Gone", async () => {
    const req1 = new NextRequest("http://localhost:3000/api/swaps/quote", {
      method: "POST",
      body: JSON.stringify({ fromTokenId: "usdc-base", zecAmount: 0.1, targetZecAddress: "tm123" }),
    });
    const res1 = await postQuote(req1);
    assert.strictEqual(res1.status, 410);

    const req2 = new NextRequest("http://localhost:3000/api/swaps/test123/settle", {
      method: "POST",
      body: JSON.stringify({ zecTxid: "spoofed_tx" }),
    });
    const res2 = await postSettle(req2);
    assert.strictEqual(res2.status, 410);

    const req3 = new NextRequest("http://localhost:3000/api/swaps/test123/status", {
      method: "GET",
    });
    const res3 = await getStatus(req3);
    assert.strictEqual(res3.status, 410);
  });

  console.log("\n--------------------------------------------------------------------------");
  console.log(`Swap Retirement Tests: ${passed} / ${total} passed (${Math.round((passed / total) * 100)}%)`);
  console.log("--------------------------------------------------------------------------\n");

  if (passed < total) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
