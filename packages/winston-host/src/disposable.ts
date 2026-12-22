/** Anything that can be cleaned up; matches `vscode.Disposable`. */
export interface Disposable {
  dispose(): void;
}
