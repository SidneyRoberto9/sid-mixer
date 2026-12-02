import Adw from "gi://Adw?version=1"
import Gdk from "gi://Gdk?version=4.0"
import Graphene from "gi://Graphene"
import Gtk from "gi://Gtk?version=4.0"
import { clamp } from "../util.js"
import { withCursor } from "./ui.js"

export type ReorderItem = { id: string; widget: Gtk.Widget; handle: Gtk.Widget }

export type ReorderOptions = {
  axis: "x" | "y"
  gap: number
  // Size across the axis that every item is forced to (strip height is natural; bus rows are this wide).
  crossSize?: number
  mainSize?: number
  // Spoken after a move: "Discord movido para a posição 1 de 4 em apps".
  describe: (id: string, index: number, total: number) => string
  hint: string
  scroller?: Gtk.ScrolledWindow
  onReorder: (ids: string[]) => void
}

type Point = { x: number; y: number }

// The generated typings declare no parameters for this constructor; GJS wraps the JS function in a closure.
const callbackTarget = (callback: (value: number) => void): Adw.AnimationTarget =>
  (Adw.CallbackAnimationTarget.new as unknown as (fn: (value: number) => void) => Adw.AnimationTarget)(callback)

const LIFT_MS = 120
const SLIDE_MS = 160
const DROP_MS = 120
const LIFT_PX = 10
const DRAG_THRESHOLD = 6
const PLACEHOLDER = "__placeholder"

type Drag = {
  item: ReorderItem
  from: number
  target: number
  start: Point
  origin: Point
  size: Point
  cancelled: boolean
  moved: boolean
  // Pointer-driven coordinate along the axis, and the 0..1 progress of the 120 ms lift (only the cross axis eases).
  main: number
  lift: number
}

// Reorder-by-drag for a row of strips or a column of bus rows, built on Gtk.Fixed so every item can be placed (and
// animated) by hand. Layout, lift, slide, drop and Esc follow Doop frame 2.8; Alt+arrows do the same from the keyboard.
export class ReorderList {
  static active: ReorderList | null = null
  static readonly all = new Set<ReorderList>()

  readonly root = new Gtk.Fixed()
  private items: ReorderItem[] = []
  private readonly positions = new Map<string, Point>()
  private readonly keyed = new WeakSet<Gtk.Widget>()
  // Per handle: grab at rest, grabbing while its item is lifted.
  private readonly grips = new WeakMap<Gtk.Widget, (held: boolean) => void>()
  private readonly placeholder = new Gtk.Box({ css_classes: ["whismur-drop-placeholder"] })
  private readonly denied = new Gtk.Label({
    css_classes: ["whismur-drop-denied"],
    wrap: true,
    justify: Gtk.Justification.CENTER,
  })
  private slide: Adw.TimedAnimation | null = null
  private drag: Drag | null = null

  constructor(private readonly options: ReorderOptions) {
    ReorderList.all.add(this)
    this.root.set_halign(Gtk.Align.START)
    this.root.set_valign(Gtk.Align.START)
    const gesture = new Gtk.GestureDrag()
    gesture.connect("drag-begin", (_g: Gtk.GestureDrag, x: number, y: number) => this.begin(gesture, x, y))
    gesture.connect("drag-update", (_g: Gtk.GestureDrag, dx: number, dy: number) => this.update(gesture, dx, dy))
    gesture.connect("drag-end", (_g: Gtk.GestureDrag, dx: number, dy: number) => this.end(dx, dy))
    this.root.add_controller(gesture)
  }

  get ids(): string[] {
    return this.items.map((item) => item.id)
  }

  setItems(next: ReorderItem[]): void {
    if (this.drag) {
      return
    }

    const keep = new Set(next.map((item) => item.widget))
    for (const item of this.items) {
      if (!keep.has(item.widget)) {
        this.root.remove(item.widget)
        this.positions.delete(item.id)
      }
    }
    for (const item of next) {
      if (item.widget.get_parent() !== this.root) {
        this.root.put(item.widget, 0, 0)
      }
      if (this.options.axis === "y" && this.options.crossSize) {
        item.widget.set_size_request(this.options.crossSize, -1)
      }
      this.watchKeys(item)
      if (!this.grips.has(item.handle)) {
        this.grips.set(item.handle, withCursor(item.handle, "drag"))
      }
    }
    this.items = next
    this.relayout(false)
  }

  // Positions every item from the committed order. Called after each render, since heights follow the content.
  relayout(animate: boolean): void {
    const targets = this.slots(this.items.map((item) => item.id))
    this.moveAll(targets, animate ? SLIDE_MS : 0)
  }

  private sizeOf(item: ReorderItem): Point {
    const { axis, crossSize, mainSize } = this.options
    if (axis === "x") {
      const width = mainSize ?? item.widget.measure(Gtk.Orientation.HORIZONTAL, -1)[1]
      const height = item.widget.measure(Gtk.Orientation.VERTICAL, width)[1]

      return { x: width, y: height }
    }

    const width = crossSize ?? item.widget.measure(Gtk.Orientation.HORIZONTAL, -1)[1]
    const height = item.widget.measure(Gtk.Orientation.VERTICAL, width)[1]

    return { x: width, y: height }
  }

  // Slot positions for an order of ids; the dragged item's id may be the placeholder, sized like the dragged one.
  private slots(order: string[], placeholderSize?: Point): Map<string, Point> {
    const result = new Map<string, Point>()
    let cursor = 0
    for (const id of order) {
      const item = this.items.find((candidate) => candidate.id === id)
      const size = id === PLACEHOLDER ? placeholderSize : item ? this.sizeOf(item) : undefined
      if (!size) {
        continue
      }

      result.set(id, this.options.axis === "x" ? { x: cursor, y: 0 } : { x: 0, y: cursor })
      cursor += (this.options.axis === "x" ? size.x : size.y) + this.options.gap
    }

    return result
  }

  private apply(id: string, point: Point): void {
    this.positions.set(id, point)
    const widget = id === PLACEHOLDER ? this.placeholder : this.items.find((item) => item.id === id)?.widget
    if (widget && widget.get_parent() === this.root) {
      this.root.move(widget, Math.round(point.x), Math.round(point.y))
    }
  }

  private moveAll(targets: Map<string, Point>, duration: number, skip?: string): void {
    this.slide?.pause()
    this.slide = null
    const from = new Map<string, Point>()
    for (const [id, to] of targets) {
      from.set(id, this.positions.get(id) ?? to)
    }
    if (duration === 0) {
      for (const [id, to] of targets) {
        if (id !== skip) {
          this.apply(id, to)
        }
      }

      return
    }

    const target = callbackTarget((value: number) => {
      for (const [id, to] of targets) {
        const start = from.get(id) ?? to
        if (id !== skip) {
          this.apply(id, { x: start.x + (to.x - start.x) * value, y: start.y + (to.y - start.y) * value })
        }
      }
    })
    const animation = new Adw.TimedAnimation({
      widget: this.root,
      value_from: 0,
      value_to: 1,
      duration,
      easing: Adw.Easing.EASE_OUT_CUBIC,
      target,
    })
    this.slide = animation
    animation.play()
  }

  private begin(gesture: Gtk.GestureDrag, x: number, y: number): void {
    this.drag = null
    const picked = this.root.pick(x, y, Gtk.PickFlags.DEFAULT)
    const item = picked ? this.grabbed(picked) : null
    if (!item) {
      gesture.set_state(Gtk.EventSequenceState.DENIED)

      return
    }

    const origin = this.positions.get(item.id) ?? { x: 0, y: 0 }
    const index = this.items.indexOf(item)
    this.drag = {
      item,
      from: index,
      target: index,
      start: { x, y },
      origin,
      size: this.sizeOf(item),
      cancelled: false,
      moved: false,
      main: this.options.axis === "x" ? origin.x : origin.y,
      lift: 0,
    }
  }

  // The widget under the pointer counts only if it sits in a handle and is not an interactive control.
  private grabbed(picked: Gtk.Widget): ReorderItem | null {
    for (const item of this.items) {
      if (picked === item.handle || picked.is_ancestor(item.handle)) {
        for (let node: Gtk.Widget | null = picked; node && node !== item.handle; node = node.get_parent()) {
          if (node instanceof Gtk.Button) {
            return null
          }
        }

        return item
      }
    }

    return null
  }

  private update(gesture: Gtk.GestureDrag | null, dx: number, dy: number): void {
    const drag = this.drag
    if (!drag || drag.cancelled) {
      return
    }
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) {
        return
      }

      drag.moved = true
      gesture?.set_state(Gtk.EventSequenceState.CLAIMED)
      this.lift(drag)
    }

    const horizontal = this.options.axis === "x"
    const total = this.items.length
    const mainSize = horizontal ? drag.size.x : drag.size.y
    const pointerMain = (horizontal ? drag.origin.x + dx : drag.origin.y + dy) + 0
    const maxMain = Math.max(0, this.totalMain() - mainSize)
    const main = clamp(pointerMain, -mainSize / 2, maxMain + mainSize / 2)
    drag.main = main
    this.placeDragged(drag)
    this.autoScroll(drag, dx, dy)

    const others = this.items.filter((item) => item !== drag.item)
    const center = main + mainSize / 2
    let target = 0
    for (const other of others) {
      const slot = this.slots(this.items.map((item) => item.id)).get(other.id) ?? { x: 0, y: 0 }
      const size = this.sizeOf(other)
      const mid = horizontal ? slot.x + size.x / 2 : slot.y + size.y / 2
      if (mid < center) {
        target++
      }
    }
    target = clamp(target, 0, total - 1)
    this.showDeniedWhenOutside(drag, dx, dy)
    if (target !== drag.target) {
      drag.target = target
      this.openGap(drag, SLIDE_MS)
    }
  }

  private totalMain(): number {
    const slots = this.slots(this.items.map((item) => item.id))
    let end = 0
    for (const item of this.items) {
      const slot = slots.get(item.id)
      const size = this.sizeOf(item)
      if (slot) {
        end = Math.max(end, this.options.axis === "x" ? slot.x + size.x : slot.y + size.y)
      }
    }

    return end
  }

  private lift(drag: Drag): void {
    ReorderList.active = this
    drag.item.widget.add_css_class("lifted")
    this.grips.get(drag.item.handle)?.(true)
    this.root.put(this.placeholder, drag.origin.x, drag.origin.y)
    drag.item.widget.insert_before(this.root, null)
    this.placeholder.set_size_request(Math.round(drag.size.x), Math.round(drag.size.y))
    this.positions.set(PLACEHOLDER, drag.origin)
    const rise = callbackTarget((value: number) => {
      drag.lift = value
      this.placeDragged(drag)
    })
    new Adw.TimedAnimation({
      widget: this.root,
      value_from: 0,
      value_to: 1,
      duration: LIFT_MS,
      easing: Adw.Easing.EASE_OUT_CUBIC,
      target: rise,
    }).play()
  }

  // The dragged item follows the pointer along the axis and rises 10 px (strips) or slides 20 px right (bus rows).
  private placeDragged(drag: Drag): void {
    const horizontal = this.options.axis === "x"
    const cross = horizontal ? drag.origin.y - LIFT_PX * drag.lift : drag.origin.x + LIFT_PX * 2 * drag.lift
    this.apply(drag.item.id, horizontal ? { x: drag.main, y: cross } : { x: cross, y: drag.main })
  }

  private animateItem(id: string, to: Point, duration: number, done?: () => void): void {
    const from = this.positions.get(id) ?? to
    const target = callbackTarget((value: number) => {
      this.apply(id, { x: from.x + (to.x - from.x) * value, y: from.y + (to.y - from.y) * value })
    })
    const animation = new Adw.TimedAnimation({
      widget: this.root,
      value_from: 0,
      value_to: 1,
      duration,
      easing: Adw.Easing.EASE_OUT_CUBIC,
      target,
    })
    if (done) {
      animation.connect("done", done)
    }
    animation.play()
  }

  // Neighbours slide so the dashed placeholder sits in the target slot.
  private openGap(drag: Drag, duration: number): void {
    const order = this.items.filter((item) => item !== drag.item).map((item) => item.id)
    order.splice(drag.target, 0, PLACEHOLDER)
    this.moveAll(this.slots(order, drag.size), duration, drag.item.id)
  }

  private autoScroll(drag: Drag, dx: number, dy: number): void {
    const scroller = this.options.scroller
    if (!scroller || !drag.moved) {
      return
    }

    const horizontal = this.options.axis === "x"
    const adjustment = horizontal ? scroller.get_hadjustment() : scroller.get_vadjustment()
    const point = new Graphene.Point({ x: drag.start.x + dx, y: drag.start.y + dy })
    const [ok, inScroller] = this.root.compute_point(scroller, point)
    if (!ok) {
      return
    }

    const at = horizontal ? inScroller.x : inScroller.y
    const span = horizontal ? scroller.get_width() : scroller.get_height()
    if (at < 48) {
      adjustment.set_value(adjustment.get_value() - 14)
    } else if (at > span - 48) {
      adjustment.set_value(adjustment.get_value() + 14)
    }
  }

  private showDeniedWhenOutside(drag: Drag, dx: number, dy: number): void {
    const point = new Graphene.Point({ x: drag.start.x + dx, y: drag.start.y + dy })
    for (const other of ReorderList.all) {
      if (other === this) {
        continue
      }

      other.setDenied(this.pointerOver(other, point), this.options.hint, drag.size)
    }
  }

  // True when a point in this list's coordinates sits over the visible part of `other`.
  private pointerOver(other: ReorderList, point: Graphene.Point): boolean {
    const area = other.options.scroller ?? other.root
    const [ok, inside] = this.root.compute_point(area, point)

    return ok && inside.x >= 0 && inside.y >= 0 && inside.x <= area.get_width() && inside.y <= area.get_height()
  }

  private setDenied(on: boolean, hint: string, size: Point): void {
    if (on && this.denied.get_parent() !== this.root) {
      this.denied.set_label(hint)
      this.denied.set_size_request(Math.round(size.x), Math.round(size.y))
      this.root.put(this.denied, 0, 0)
    } else if (!on && this.denied.get_parent() === this.root) {
      this.root.remove(this.denied)
    }
  }

  private clearDenied(): boolean {
    let any = false
    for (const other of ReorderList.all) {
      if (other.denied.get_parent() === other.root) {
        any = true
        other.setDenied(false, "", { x: 0, y: 0 })
      }
    }

    return any
  }

  private end(dx: number, dy: number): void {
    const drag = this.drag
    if (!drag?.moved) {
      this.drag = null

      return
    }

    const refused = this.clearDenied() || this.pointerOutside(drag, dx, dy)
    if (drag.cancelled) {
      return
    }

    this.finish(drag, refused ? drag.from : drag.target, refused ? SLIDE_MS : DROP_MS)
  }

  private pointerOutside(drag: Drag, dx: number, dy: number): boolean {
    for (const other of ReorderList.all) {
      if (other === this) {
        continue
      }

      if (this.pointerOver(other, new Graphene.Point({ x: drag.start.x + dx, y: drag.start.y + dy }))) {
        return true
      }
    }

    return false
  }

  // Settles the dragged item into slot `index`, then commits the new order.
  private finish(drag: Drag, index: number, duration: number): void {
    const order = this.items.filter((item) => item !== drag.item).map((item) => item.id)
    order.splice(index, 0, drag.item.id)
    const slots = this.slots(order)
    const slot = slots.get(drag.item.id) ?? drag.origin
    const others = new Map([...slots].filter(([id]) => id !== drag.item.id))
    this.moveAll(others, duration, drag.item.id)
    this.animateItem(drag.item.id, slot, duration, () => {
      drag.item.widget.remove_css_class("lifted")
      this.grips.get(drag.item.handle)?.(false)
      this.root.remove(this.placeholder)
      this.positions.delete(PLACEHOLDER)
      const changed = index !== drag.from
      this.items = order
        .map((id) => this.items.find((item) => item.id === id))
        .filter((item): item is ReorderItem => !!item)
      this.drag = null
      ReorderList.active = null
      this.relayout(false)
      if (changed) {
        this.options.onReorder(this.ids)
        this.announce(drag.item.id)
      }
    })
  }

  // Esc during a drag: everything glides back and nothing is saved.
  cancel(): boolean {
    const drag = this.drag
    if (!drag?.moved || drag.cancelled) {
      return false
    }

    drag.cancelled = true
    this.clearDenied()
    this.finish(drag, drag.from, SLIDE_MS)

    return true
  }

  private watchKeys(item: ReorderItem): void {
    if (this.keyed.has(item.widget)) {
      return
    }

    this.keyed.add(item.widget)
    const keys = new Gtk.EventControllerKey()
    keys.connect(
      "key-pressed",
      (_c: Gtk.EventControllerKey, keyval: number, _code: number, state: Gdk.ModifierType) => {
        if ((state & Gdk.ModifierType.ALT_MASK) === 0) {
          return false
        }

        const horizontal = this.options.axis === "x"
        const back = horizontal ? Gdk.KEY_Left : Gdk.KEY_Up
        const forward = horizontal ? Gdk.KEY_Right : Gdk.KEY_Down
        if (keyval !== back && keyval !== forward) {
          return false
        }

        this.moveBy(item.id, keyval === back ? -1 : 1)

        return true
      }
    )
    item.widget.add_controller(keys)
  }

  moveBy(id: string, delta: number): void {
    const from = this.items.findIndex((item) => item.id === id)
    const to = clamp(from + delta, 0, this.items.length - 1)
    if (from < 0 || from === to) {
      return
    }

    const next = [...this.items]
    const [moved] = next.splice(from, 1)
    if (!moved) {
      return
    }

    next.splice(to, 0, moved)
    this.items = next
    this.relayout(true)
    this.options.onReorder(this.ids)
    this.announce(id)
  }

  private announce(id: string): void {
    const index = this.items.findIndex((item) => item.id === id)
    const widget = this.items[index]?.widget
    const message = this.options.describe(id, index, this.items.length)
    const accessible = widget as unknown as { announce?: (text: string, priority: number) => void }
    accessible?.announce?.(message, Gtk.AccessibleAnnouncementPriority?.MEDIUM ?? 1)
  }

  // Dev hook for screenshots (`--drag`): starts a drag on `id` and moves it by (dx, dy) without a pointer. Esc cancels it.
  demoDrag(id: string, dx: number, dy: number): boolean {
    const item = this.items.find((candidate) => candidate.id === id)
    if (!item) {
      return false
    }

    const origin = this.positions.get(id) ?? { x: 0, y: 0 }
    this.drag = {
      item,
      from: this.items.indexOf(item),
      target: this.items.indexOf(item),
      start: { x: origin.x + 10, y: origin.y + 10 },
      origin,
      size: this.sizeOf(item),
      cancelled: false,
      moved: false,
      main: this.options.axis === "x" ? origin.x : origin.y,
      lift: 0,
    }
    this.update(null, dx, dy)

    return true
  }
}
