import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCommentBody,
  buildDiffChunks,
  classifyFilePriority,
  finalizeCombinedReview,
  parseRawUnifiedDiff,
  requestOpenRouterReview,
  shouldSkipCommentUpdate,
  sortFilesByRisk,
  splitPatchByHunks,
} from "../scripts/pr-review.mjs";

test("classifyFilePriority & sortFilesByRisk prioritize security/core over tests/docs", () => {
  const files = [
    { filename: "README.md" },
    { filename: "tests/test_install.py" },
    { filename: "docs/auth.md" },
    { filename: "popup.css" },
    { filename: "native/downloader.py" },
    { filename: "native/host.py" },
    { filename: ".github/workflows/pr-review.yml" },
    { filename: "manifest.json" },
  ];

  assert.equal(classifyFilePriority("tests/test_install.py").label, "P4-test");
  assert.equal(classifyFilePriority("docs/auth.md").label, "P5-docs");
  assert.equal(classifyFilePriority("native/host.py").label, "P0-security");
  assert.equal(classifyFilePriority(".github/workflows/pr-review.yml").label, "P0-security");

  const sorted = sortFilesByRisk(files).map((f) => f.filename);
  const hostIdx = sorted.indexOf("native/host.py");
  const coreIdx = sorted.indexOf("native/downloader.py");
  const cssIdx = sorted.indexOf("popup.css");
  const testIdx = sorted.indexOf("tests/test_install.py");
  const docIdx = sorted.indexOf("README.md");

  assert.ok(hostIdx < coreIdx);
  assert.ok(coreIdx < cssIdx);
  assert.ok(cssIdx < testIdx);
  assert.ok(testIdx < docIdx);
});

test("splitPatchByHunks preserves tail hunks instead of truncating from head", () => {
  const hunk1 = "@@ -1,3 +1,3 @@\n" + "+alpha\n".repeat(40);
  const hunk2 = "@@ -100,3 +100,3 @@\n" + "+beta\n".repeat(40);
  const hunk3 = "@@ -200,3 +200,3 @@\n+CRITICAL_TAIL_TOKEN\n";
  const patch = `${hunk1}\n${hunk2}\n${hunk3}`;

  const parts = splitPatchByHunks(patch, 350);
  assert.ok(parts.length >= 2);
  assert.ok(parts.at(-1).includes("CRITICAL_TAIL_TOKEN"));
});

test("parseRawUnifiedDiff recovers missing patches for modified and added files", () => {
  const raw = [
    "diff --git a/native/host.py b/native/host.py",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/native/host.py",
    "@@ -0,0 +1,2 @@",
    "+def main():",
    "+    pass",
    "diff --git a/old.py b/old.py",
    "deleted file mode 100644",
    "--- a/old.py",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-legacy()",
  ].join("\n");

  const map = parseRawUnifiedDiff(raw);
  assert.equal(map.get("native/host.py"), "@@ -0,0 +1,2 @@\n+def main():\n+    pass");
  assert.equal(map.get("old.py"), "@@ -1 +0,0 @@\n-legacy()");
});

test("buildDiffChunks separates ignored binaries from unreviewed overflow and packs high-risk files first", () => {
  const bigPatch = "@@ -1,2 +1,2 @@\n" + "+x = 1\n".repeat(120);
  const files = [
    { filename: "icons/logo.png", status: "added", additions: 0, deletions: 0 },
    { filename: "README.md", status: "modified", additions: 100, deletions: 0, patch: bigPatch },
    { filename: "native/host.py", status: "added", additions: 100, deletions: 0, patch: bigPatch },
    { filename: "native/downloader.py", status: "added", additions: 100, deletions: 0, patch: bigPatch },
  ];

  const { chunks, ignoredFiles, unreviewedFiles } = buildDiffChunks(files, files.length, {
    maxDiffChars: 1300,
    maxSingleFileChars: 1200,
    maxChunks: 2,
  });

  assert.equal(ignoredFiles.length, 1);
  assert.ok(ignoredFiles[0].includes("icons/logo.png"));
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].files.includes("native/host.py"));
  assert.ok(chunks[1].files.includes("native/downloader.py"));
  assert.equal(unreviewedFiles.length, 1);
  assert.ok(unreviewedFiles[0].includes("README.md"));
});

test("finalizeCombinedReview never lets Reduce drop a chunk Critical finding", () => {
  const final = finalizeCombinedReview({
    chunkReviews: [
      { score: 9, verdict: "LGTM", summary: "ok", critical: [], warning: [], suggestion: [] },
      {
        score: 4,
        verdict: "REQUEST_CHANGES",
        summary: "cmd injection",
        critical: ["native/host.py: shell=True 存在命令注入风险"],
        warning: ["缺少超时"],
        suggestion: [],
      },
    ],
    reduced: {
      score: 9,
      verdict: "LGTM",
      summary: "看起来没问题",
      critical: [],
      warning: [],
      suggestion: [],
    },
  });

  assert.equal(final.verdict, "REQUEST_CHANGES");
  assert.ok(final.score <= 6);
  assert.equal(final.critical.length, 1);
  assert.ok(final.critical[0].includes("命令注入"));
});

test("finalizeCombinedReview blocks silent LGTM when source files went unreviewed", () => {
  const final = finalizeCombinedReview({
    chunkReviews: [
      { score: 9, verdict: "LGTM", summary: "前两批无问题", critical: [], warning: [], suggestion: [] },
    ],
    unreviewedFiles: ["extra.py (exceeded max_chunks=6)"],
  });

  assert.equal(final.verdict, "REQUEST_CHANGES");
  assert.equal(final.critical.length, 0);
  assert.ok(final.warning.some((w) => w.includes("未完整审阅")));
});

test("buildCommentBody renders rolling history, workflow SHA, chunks, and separate coverage notes", () => {
  const body = buildCommentBody(
    {
      score: 9,
      verdict: "LGTM",
      summary: "全量审阅通过",
      critical: [],
      warning: [],
      suggestion: ["可补充注释"],
    },
    "",
    {
      shortSha: "1420a74",
      model: "minimax/minimax-m4",
      workflowSha: "3d5e08cc7108e9f614c58376d999ba3c0688b1ff",
      totalCostUsd: 0.04123,
      chunksReviewed: 2,
      totalChunks: 2,
      ignoredFiles: ["icons/icon128.png (lockfile/binary)"],
      unreviewedFiles: [],
    }
  );

  assert.ok(body.includes("| 第 1 轮 | `1420a74` | 9/10 ✅ LGTM |"));
  assert.ok(body.includes("qyii/ggd-workflow@3d5e08c"));
  assert.ok(body.includes("chunks: 2/2"));
  assert.ok(body.includes("不计入风险"));
  assert.ok(!body.includes("未审阅文件"));
});

test("requestOpenRouterReview retries without reasoning when finish_reason=length returns empty content and accumulates cost", async () => {
  const seenPayloads = [];
  let callCount = 0;
  const fakeFetch = async (_url, init) => {
    seenPayloads.push(JSON.parse(init.body));
    callCount++;
    if (callCount === 1) {
      return {
        ok: true,
        json: async () => ({
          choices: [{ finish_reason: "length", message: { content: "" } }],
          usage: { cost: 0.015 },
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                score: 8,
                verdict: "LGTM",
                summary: "审阅通过",
                critical: [],
                warning: [],
                suggestion: [],
              }),
            },
          },
        ],
        usage: { cost: 0.012 },
      }),
    };
  };

  const result = await requestOpenRouterReview({
    fetchImpl: fakeFetch,
    apiKey: "test-key",
    model: "minimax/minimax-m4",
    reasoningEffort: "low",
    repo: "qyii/clipdrop",
    systemPrompt: "sys",
    userPrompt: "usr",
    maxTokens: 8192,
    logger: { warn: () => {} },
  });

  assert.equal(callCount, 2);
  assert.deepEqual(seenPayloads[0].reasoning, { effort: "low" });
  assert.equal(seenPayloads[0].max_tokens, 8192);
  assert.equal(seenPayloads[1].reasoning, undefined);
  assert.equal(seenPayloads[1].max_tokens, 16384);
  assert.equal(result.verdict, "LGTM");
  assert.equal(result.score, 8);
  assert.ok(Math.abs(result.cost - 0.027) < 1e-9);
});

test("requestOpenRouterReview throws when finish_reason=stop returns empty content without retrying", async () => {
  let callCount = 0;
  const fakeFetch = async () => {
    callCount++;
    return {
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: "stop", message: { content: "" } }],
        usage: { cost: 0.005 },
      }),
    };
  };

  await assert.rejects(
    () =>
      requestOpenRouterReview({
        fetchImpl: fakeFetch,
        apiKey: "test-key",
        model: "minimax/minimax-m4",
        systemPrompt: "sys",
        userPrompt: "usr",
        logger: { warn: () => {} },
      }),
    /OpenRouter returned empty message content/
  );
  assert.equal(callCount, 1);
});

test("shouldSkipCommentUpdate skips PR comment updates whenever any chunk review call fails", () => {
  assert.equal(shouldSkipCommentUpdate({ chunkErrors: [] }), false);
  assert.equal(shouldSkipCommentUpdate({ chunkErrors: ["chunk 1: OpenRouter API 502"] }), true);
});
