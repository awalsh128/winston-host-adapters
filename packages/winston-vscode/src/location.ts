import * as vscode from "vscode";

/** A file and optional 1-based lines, the shape the shared base's `Location` also has. */
type DocumentLocation = { path: string; line?: number; endLine?: number };

/**
 * Converts a VS Code document and optional range to a location, with a workspace-relative path and
 * 1-based lines. A range that ends on line 0 or stays on one line is a single line.
 *
 * Imports nothing from Winston or the shared base, so the browser entry can use it too.
 */
export function toLocation(uri: vscode.Uri, range?: vscode.Range): DocumentLocation {
  const location: DocumentLocation = { path: vscode.workspace.asRelativePath(uri) };
  if (range) {
    location.line = range.start.line + 1;
    if (range.end.line !== 0 && range.start.line !== range.end.line) {
      location.endLine = range.end.line;
    }
  }

  return location;
}
