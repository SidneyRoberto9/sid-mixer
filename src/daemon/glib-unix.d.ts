// @girs ships no typings for GLibUnix (GLib >= 2.79.2 moved unix_signal_add here from GLib).
declare module "gi://GLibUnix" {
  const GLibUnix: {
    signal_add_full(priority: number, signum: number, handler: () => boolean): number
  }
  export default GLibUnix
}
