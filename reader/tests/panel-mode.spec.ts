import { expect, test, type Route } from "@playwright/test";
import {
  computePanelLayout,
  type BlockDTO,
  type SceneDTO,
} from "../src/lib/panelLayout";

function makeBlock(
  ordinal: number,
  text: string,
  layout: BlockDTO["layout"],
  spanType: BlockDTO["spans"][number]["type"],
  speakerName: string | null = null
): BlockDTO {
  return {
    block_id: 2000 + ordinal,
    ordinal,
    text,
    layout,
    display_breaks: [],
    spans: [
      {
        start: 0,
        end: text.length,
        type: spanType,
        speaker: null,
        explicit_name: speakerName,
        continues_previous: false,
        score: 1.0,
        source: "rule",
      },
    ],
  };
}

function summarizeLayout(blocks: BlockDTO[], scenes: SceneDTO[]) {
  return computePanelLayout(blocks, scenes).map((p) => ({
    ord: p.block.ordinal,
    kind: p.kind,
    gutter: p.gutterBefore,
    side: p.side,
    label: p.showSpeakerLabel,
    mood: p.sceneMood,
    place: p.placeLabel,
    sysRows: p.systemRows?.length ?? 0,
  }));
}

test("deterministic layout snapshots across six novel archetypes", () => {
  const archetypes: Record<string, { blocks: BlockDTO[]; scenes: SceneDTO[] }> = {
    litrpg: {
      blocks: [
        makeBlock(0, "[Class: Seer | Digestion: 45%]", "system_panel", "system"),
        makeBlock(1, "“Check the log.”", "exchange", "speech", "Klein"),
        makeBlock(2, "“Already did.”", "exchange", "speech", "Dunn"),
      ],
      scenes: [{ first_block: 2000, last_block: 2002, mood: "mystery", place_quote: "Blackthorn" }],
    },
    cultivation: {
      blocks: [
        makeBlock(0, "The sword qi split the courtyard.", "prose", "narration"),
        makeBlock(1, "He did not blink.", "beat", "narration"),
        makeBlock(2, "Not even once.", "beat", "narration"), // < 8 blocks apart -> demoted to narration!
      ],
      scenes: [{ first_block: 2000, last_block: 2002, mood: "action", place_quote: "" }],
    },
    ensemble_mystery: {
      blocks: [
        makeBlock(0, "“North gate,” Mara said.", "exchange", "speech", "Mara"),
        makeBlock(1, "“East canal,” Orsk replied.", "exchange", "speech", "Orsk"),
        makeBlock(2, "“Who paid the ferryman?”", "exchange", "speech", null),
        makeBlock(3, "***", "scene_cut", "narration"),
        makeBlock(4, "Fog rolled over the quay.", "prose", "narration"),
      ],
      scenes: [
        { first_block: 2000, last_block: 2002, mood: "mystery", place_quote: "Lower Gate" },
        { first_block: 2004, last_block: 2004, mood: "tense", place_quote: "East Quay" },
      ],
    },
    first_person: {
      blocks: [
        makeBlock(0, "I shouldn't have opened the letter.", "prose", "thought"),
        makeBlock(1, "Dear Brother, burn this before dawn.", "letter", "document"),
      ],
      scenes: [{ first_block: 2000, last_block: 2001, mood: "somber", place_quote: "" }],
    },
    banter_romance: {
      blocks: [
        makeBlock(0, "“You're late.”", "exchange", "speech", "Aria"),
        makeBlock(1, "“Traffic.”", "exchange", "speech", "Devon"),
        makeBlock(2, "“You walked.”", "exchange", "speech", "Aria"),
        makeBlock(3, "“Fast walkers.”", "exchange", "speech", "Devon"),
      ],
      scenes: [{ first_block: 2000, last_block: 2003, mood: "calm", place_quote: "" }],
    },
    western_fantasy: {
      blocks: Array.from({ length: 28 }, (_, i) =>
        i === 1 || i === 10 || i === 19 || i === 27
          ? makeBlock(i, `Dramatic beat ${i}.`, "beat", "narration")
          : makeBlock(i, `Prose paragraph ${i}.`, "prose", "narration")
      ),
      scenes: [{ first_block: 2000, last_block: 2027, mood: "neutral", place_quote: "" }],
    },
  };

  // Run twice to guarantee pure determinism
  for (const [name, fixture] of Object.entries(archetypes)) {
    const run1 = summarizeLayout(fixture.blocks, fixture.scenes);
    const run2 = summarizeLayout(fixture.blocks, fixture.scenes);
    expect(run1, `${name} must be deterministic`).toEqual(run2);
  }

  // Verify key invariants
  const litrpg = summarizeLayout(archetypes.litrpg.blocks, archetypes.litrpg.scenes);
  expect(litrpg[0].sysRows).toBe(2);
  expect(litrpg[1].side).toBe("left");
  expect(litrpg[2].side).toBe("right");
  expect(litrpg[2].gutter).toBe("tight");

  const cult = summarizeLayout(archetypes.cultivation.blocks, archetypes.cultivation.scenes);
  expect(cult[1].kind).toBe("beat");
  expect(cult[2].kind).toBe("narration"); // adjacent beat demoted

  const mystery = summarizeLayout(
    archetypes.ensemble_mystery.blocks,
    archetypes.ensemble_mystery.scenes
  );
  expect(mystery[2].side).toBe("neutral"); // unattributed stays neutral
  expect(mystery[3].place).toBe("East Quay");

  const fantasy = summarizeLayout(
    archetypes.western_fantasy.blocks,
    archetypes.western_fantasy.scenes
  );
  const beats = fantasy.filter((p) => p.kind === "beat");
  expect(beats.length).toBe(3); // capped at 3 even when 4 are >= 8 apart
});

function cors(route: Route) {
  return {
    "Access-Control-Allow-Origin":
      route.request().headers()["origin"] ?? "http://localhost:3000",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
  };
}

async function jsonRoute(route: Route, data: unknown) {
  const headers = cors(route);
  if (route.request().method() === "OPTIONS") {
    await route.fulfill({ status: 204, headers });
    return;
  }
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    headers,
    body: JSON.stringify(data),
  });
}

test("Panel Mode: upward-scroll mood, Focus Beat 60% default, and reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 720 });

  const blocks: BlockDTO[] = [
    ...Array.from({ length: 14 }, (_, i) =>
      i % 2 === 0
        ? makeBlock(i, `“Mystery line ${i}.”`, "exchange", "speech", i % 4 === 0 ? "Mara" : "Orsk")
        : makeBlock(i, `Cold gray fog drifted through alley ${i}.`, "prose", "narration")
    ),
    makeBlock(14, "***", "scene_cut", "narration"),
    ...Array.from({ length: 14 }, (_, j) =>
      makeBlock(15 + j, `Blades clashed across the lower gate (${j}).`, "prose", "narration")
    ),
  ];

  await page.route("http://127.0.0.1:8000/novels", (r) =>
    jsonRoute(r, [
      {
        id: 1,
        title: "Panel Mode Novel",
        author: "Test",
        source_format: "txt",
        chapter_count: 1,
        position: 0,
        furthest_finished: 0,
      },
    ])
  );
  await page.route("http://127.0.0.1:8000/novels/1/chapters", (r) =>
    jsonRoute(r, [{ id: 10, ordinal: 0, title: "Gray Fog" }])
  );
  await page.route("http://127.0.0.1:8000/novels/1/chapters/0", (r) =>
    jsonRoute(r, {
      novel_id: 1,
      chapter_id: 10,
      ordinal: 0,
      total_chapters: 1,
      title: "Gray Fog",
      version: 1,
      enrichment_tier: "model",
      text_sha256: "xyz",
      scenes: [
        { first_block: 2000, last_block: 2013, mood: "mystery", place_quote: "Gray Fog" },
        { first_block: 2015, last_block: 2028, mood: "tense", place_quote: "Lower Gate" },
      ],
      blocks,
    })
  );
  await page.route("http://127.0.0.1:8000/novels/1/progress", (r) =>
    jsonRoute(r, { novel_id: 1, position: 0, furthest_finished: 0 })
  );
  await page.route("http://127.0.0.1:8000/novels/1/cast*", (r) =>
    jsonRoute(r, { novel_id: 1, at: 0, members: [] })
  );
  await page.route("http://127.0.0.1:8000/novels/1/corrections", (r) =>
    jsonRoute(r, [])
  );
  await page.route("http://127.0.0.1:8000/chapters/10/inspect", (r) =>
    jsonRoute(r, { chapter_id: 10, novel_id: 1, ordinal: 0, enrichment_tier: "model", items: [] })
  );
  await page.route("http://127.0.0.1:8000/novels/1/events", (r) =>
    r.fulfill({ status: 200, contentType: "text/event-stream", headers: cors(r), body: ": ok\n\n" })
  );

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByText("Panel Mode Novel").click();

  // Switch from default Calm Mode to Panel Mode
  await page.getByTestId("mode-panel-btn").click();
  const root = page.getByTestId("reader-root");
  await expect(root).toHaveAttribute("data-mood", "mystery");

  // Scroll down into the second scene -> mood transitions to "tense"
  const secondSceneBlk = page.getByTestId("block-2024");
  await secondSceneBlk.scrollIntoViewIfNeeded();
  await expect(root).toHaveAttribute("data-mood", "tense");

  // Scroll back UP to the first scene -> mood accurately returns to "mystery"
  const firstSceneBlk = page.getByTestId("block-2002");
  await firstSceneBlk.scrollIntoViewIfNeeded();
  await expect(root).toHaveAttribute("data-mood", "mystery");

  // Opt-in Focus Beat defaults to 60% dimming
  await page.getByTestId("focus-beat-toggle").click();
  await expect(page.getByTestId("focus-dim-slider")).toHaveValue("60");

  // Under prefers-reduced-motion: reduce, panels have animation: none
  const animName = await firstSceneBlk.evaluate(
    (el) => getComputedStyle(el).animationName
  );
  expect(animName).toBe("none");
});
