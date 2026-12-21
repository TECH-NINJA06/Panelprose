import { expect, test, type Route } from "@playwright/test";

function corsHeaders(route: Route): Record<string, string> {
  return {
    "Access-Control-Allow-Origin":
      route.request().headers()["origin"] ?? "http://127.0.0.1:3000",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
  };
}

async function fulfillJson(route: Route, data: unknown, status = 200) {
  const headers = corsHeaders(route);
  if (route.request().method() === "OPTIONS") {
    await route.fulfill({ status: 204, headers });
    return;
  }
  await route.fulfill({
    status,
    contentType: "application/json",
    headers,
    body: JSON.stringify(data),
  });
}

test("height-changing SSE patch does not move the line being read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  page.on("pageerror", (err) => console.error("[pageerror]", err));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error("[console.error]", msg.text());
  });


  const blocks = Array.from({ length: 40 }, (_, i) => {
    const text =
      i % 2 === 0
        ? `“Line number ${i + 1} echoed down the stairwell.”`
        : `Rain tapped steadily against the narrow casement window (${i + 1}).`;
    return {
      block_id: 1000 + i,
      ordinal: i,
      text,
      layout: i % 2 === 0 ? "exchange" : "prose",
      display_breaks: [],
      spans: [
        {
          start: 0,
          end: text.length,
          type: i % 2 === 0 ? "speech" : "narration",
          speaker: null,
          explicit_name: null,
          continues_previous: false,
          score: 1.0,
          source: "rule",
        },
      ],
    };
  });

  await page.route("http://127.0.0.1:8000/novels", (route) =>
    fulfillJson(route, [
      {
        id: 1,
        title: "Stability Test Novel",
        author: "Test",
        source_format: "txt",
        chapter_count: 1,
        position: 0,
        furthest_finished: 0,
      },
    ])
  );
  await page.route("http://127.0.0.1:8000/novels/1/chapters", (route) =>
    fulfillJson(route, [{ id: 10, ordinal: 0, title: "Chapter One" }])
  );
  await page.route("http://127.0.0.1:8000/novels/1/chapters/0", (route) =>
    fulfillJson(route, {
      novel_id: 1,
      chapter_id: 10,
      ordinal: 0,
      total_chapters: 1,
      title: "Chapter One",
      version: 1,
      enrichment_tier: "rules",
      text_sha256: "abc",
      scenes: [
        { first_block: 1000, last_block: 1039, mood: "neutral", place_quote: "" },
      ],
      blocks,
    })
  );
  await page.route("http://127.0.0.1:8000/novels/1/progress", (route) =>
    fulfillJson(route, { novel_id: 1, position: 0, furthest_finished: 0 })
  );
  await page.route("http://127.0.0.1:8000/novels/1/cast*", (route) =>
    fulfillJson(route, { novel_id: 1, at: 0, members: [] })
  );
  await page.route("http://127.0.0.1:8000/novels/1/corrections", (route) =>
    fulfillJson(route, [])
  );
  await page.route("http://127.0.0.1:8000/chapters/10/inspect", (route) =>
    fulfillJson(route, {
      chapter_id: 10,
      novel_id: 1,
      ordinal: 0,
      enrichment_tier: "rules",
      items: [],
    })
  );

  // Deliver a delayed height-changing patch (adds speaker pill to blocks 2, 16, and 38)
  const patchedBlocks = [blocks[2], blocks[16], blocks[38]].map((b) => ({
    ...b,
    spans: [{ ...b.spans[0], explicit_name: "Mara", score: 0.98, source: "model" }],
  }));
  const patchPayload = JSON.stringify({
    type: "chapter_patch",
    novel_id: 1,
    chapter_id: 10,
    ordinal: 0,
    base: 1,
    version: 2,
    enrichment_tier: "model",
    scenes: [
      { first_block: 1000, last_block: 1039, mood: "neutral", place_quote: "" },
    ],
    changed_blocks: patchedBlocks,
  });

  await page.route("http://127.0.0.1:8000/novels/1/events", async (route) => {
    const headers = {
      ...corsHeaders(route),
      "Cache-Control": "no-cache",
    };
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    await new Promise((r) => setTimeout(r, 800));
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      headers,
      body: `event: chapter_patch\ndata: ${patchPayload}\n\n`,
    });
  });

  await page.goto("/");
  await page.getByText("Stability Test Novel").click();

  const anchor = page.getByTestId("block-1016");
  await expect(anchor).toBeVisible();
  await anchor.evaluate((el) =>
    el.scrollIntoView({ behavior: "instant", block: "center" })
  );
  const beforeY = (await anchor.boundingBox())!.y;

  const applyBtn = page.getByTestId("apply-pending-btn");
  await expect(applyBtn).toBeVisible({ timeout: 5000 });
  const afterBufferedY = (await anchor.boundingBox())!.y;
  expect(Math.abs(afterBufferedY - beforeY)).toBeLessThanOrEqual(1);

  await applyBtn.click();
  await expect(applyBtn).toBeHidden();
  const afterFlushY = (await anchor.boundingBox())!.y;
  expect(Math.abs(afterFlushY - beforeY)).toBeLessThanOrEqual(1);
});
