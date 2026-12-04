// Preloaded into the backup CLI by tests/scripts/backup.test.ts. Prints a line on stdout at every FileHandle
// sync, naming whether the handle is a file or a folder and what the --out folder holds at that moment, so the
// test can read the order of syncs, renames and the success line from the real process.
import { fstatSync, readdirSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";

const folder = dirname(process.argv[process.argv.indexOf("--out") + 1]!);
const probe = await open(folder, "r");
const handles: FileHandle = Object.getPrototypeOf(probe);
await probe.close();
const sync = handles.sync;
handles.sync = function (this: FileHandle) {
  const kind = fstatSync(this.fd).isDirectory() ? "folder" : "file";
  console.log(`synced a ${kind} while the folder held ${readdirSync(folder).sort().join(", ")}`);
  return sync.call(this);
};
