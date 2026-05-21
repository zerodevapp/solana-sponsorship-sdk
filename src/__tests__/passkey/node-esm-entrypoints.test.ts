import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC_DIR = join(__dirname, "..", "..");

function listRuntimeSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      files.push(...listRuntimeSourceFiles(fullPath));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }

  return files;
}

describe("runtime source specifiers", () => {
  it("uses explicit .js extensions for all relative imports and exports", () => {
    const offenders: string[] = [];

    for (const filePath of listRuntimeSourceFiles(SRC_DIR)) {
      const source = readFileSync(filePath, "utf8");

      for (const match of source.matchAll(/from\s+["'](\.{1,2}\/[^"']+)["']/g)) {
        const specifier = match[1]!;
        if (!specifier.endsWith(".js")) {
          offenders.push(`${relative(SRC_DIR, filePath)} -> ${specifier}`);
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
