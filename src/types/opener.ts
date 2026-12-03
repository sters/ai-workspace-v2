/**
 * An external tool (editor, terminal, browser, ...) the workspace "Open in..."
 * menu launches on a path. Names are unique; `command` runs through `sh -c`
 * with `{path}` replaced by the quoted target path.
 */
export interface Opener {
  name: string;
  command: string;
}
