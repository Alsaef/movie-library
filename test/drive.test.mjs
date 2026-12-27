import { test } from "node:test";
import assert from "node:assert/strict";

// Mirror of extractDriveFileId in src/index.ts (kept dependency-free for node --test).
function extractDriveFileId(input) {
  const value = (input || "").trim();
  if (!value) return null;
  if (/^[A-Za-z0-9_-]{10,}$/.test(value)) return value;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!/(^|\.)google\.com$/.test(url.hostname)) return null;
  if (/\/drive\/folders\//.test(url.pathname)) return null;
  const pathMatch = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/);
  if (pathMatch) return pathMatch[1];
  const idParam = url.searchParams.get("id");
  if (idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam)) return idParam;
  return null;
}

const ID = "1AbC_dEfGhIjKlMnOpQrStUvWxYz012345";
test("drive link parsing", () => {
  assert.equal(extractDriveFileId(`https://drive.google.com/file/d/${ID}/view?usp=sharing`), ID);
  assert.equal(extractDriveFileId(`https://drive.google.com/file/d/${ID}/preview`), ID);
  assert.equal(extractDriveFileId(`https://drive.google.com/open?id=${ID}`), ID);
  assert.equal(extractDriveFileId(`https://drive.google.com/uc?export=download&id=${ID}`), ID);
  assert.equal(extractDriveFileId(`https://docs.google.com/file/d/${ID}/view`), ID);
  assert.equal(extractDriveFileId(ID), ID);
  assert.equal(extractDriveFileId(`https://drive.google.com/drive/folders/${ID}`), null);
  assert.equal(extractDriveFileId(`https://evil.example.com/file/d/${ID}/view`), null);
  assert.equal(extractDriveFileId("https://drive.google.com/file/d/short/view"), null);
  assert.equal(extractDriveFileId("not a link"), null);
  assert.equal(extractDriveFileId(""), null);
});
