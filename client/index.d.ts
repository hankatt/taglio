export interface MountOptions {
  /** The port `taglio watch` listens on. `taglio init` writes the project's own. */
  port?: number
  /** The server's full address. Without it, the page's own host when that is a private address
   *  or a .local name, and localhost otherwise. */
  server?: string
}

/** Puts the taglio pencil on the page. Does nothing outside a browser. */
export function mount(options?: MountOptions): void
