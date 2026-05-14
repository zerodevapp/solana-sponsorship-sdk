import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("./testing subpath export (A5)", () => {
  const pkgPath = join(__dirname, "..", "..", "..", "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    exports: Record<string, { types?: string; default?: string }>;
    files?: string[];
  };

  it("declares a './testing' entry in package.json#exports", () => {
    expect(pkg.exports).toBeDefined();
    expect(pkg.exports["./testing"]).toBeDefined();
  });

  it("./testing exports has both types and default targets that resolve in dist/", () => {
    const entry = pkg.exports["./testing"];
    expect(entry.types).toMatch(/^\.\/dist\/.*testing\.d\.ts$/);
    expect(entry.default).toMatch(/^\.\/dist\/.*testing\.js$/);
  });

  it("preserves the existing '.' entry untouched", () => {
    const root = pkg.exports["."];
    expect(root).toBeDefined();
    expect(root.types).toBe("./dist/index.d.ts");
    expect(root.default).toBe("./dist/index.js");
  });

  it("'files' continues to publish the dist directory (so /testing ships)", () => {
    expect(pkg.files).toBeDefined();
    expect(pkg.files!.includes("dist")).toBe(true);
  });
});
