// Layout logic for the Work Wonders bar widget, kept Qt-free so tests/run can check
// it under node against recorded hyprctl output.
//
// Input is what hyprctl prints: { monitors, workspaces, rules } from
// `hyprctl -j monitors`, `hyprctl -j workspaces` and `hyprctl -j workspacerules`.
// Output is one group per monitor, in the order sortedMonitors() explains,
// each listing the workspaces that belong to it:
//
//   [{ monitor: "DP-1", focused: false,
//      workspaces: [{ id: 2, label: "2", special: false, shown: true,
//                     under: false, occupied: true }, ...] }]
//
// Special workspaces (scratchpad, drop-down terminal...) follow
// options.specials: "open" (default) lists one only while it is open, on the
// monitor showing it; "always" also lists it on the monitor it last lived on;
// "hide" never lists them. While one is open it is the shown cell and the
// regular workspace underneath is marked "under". options.specialLabels maps a
// name ("scratchpad") to its label; the default is its first letter. A label
// can also be {"text": "Q", "invert": false}: the open special then isn't drawn
// as a filled block, just its label (cell.invert).
//
// Omarchy 4.5 per-monitor workspaces (default/hypr/monitor-workspaces.lua):
// every monitor owns a block of ten, laptop 1-10, the next 11-20, recorded per
// connector in data.blocks ({"DP-1": 1}). Then each monitor lists its own
// block numbered 1-10 (cell.slot; the tenth reads "0"): the first `alwaysShow`
// (default 5) always, the rest while they exist, then any workspace of
// another block that is on it (cell.guest), as Omarchy's own widget does.
// options.perMonitor: true, false, or "auto" (default): on when no numbered
// workspace rules pin workspaces to monitors and either two connected
// monitors have blocks or a workspace above 10 exists.
//
// Otherwise a workspace belongs to the monitor it is on right now. One that doesn't
// exist yet belongs to the monitor its workspace rule names, so empty slots
// stay clickable where they will open. Without any numbered workspace rules,
// workspaces 1 to `alwaysShow` (default 5, like Omarchy's own widget) are shown
// on the focused monitor, which is where Hyprland would create them.

// A special workspace's label: { label, invert } from
// options.specialLabels.
function specialLabel(spec, short) {
  var letter = short.charAt(0).toUpperCase()
  if (spec === undefined || spec === null) return { label: letter, invert: true }
  if (typeof spec === "object") {
    return {
      label: spec.text !== undefined ? String(spec.text) : letter,
      invert: spec.invert !== false
    }
  }
  return { label: String(spec), invert: true }
}

function numericId(value) {
  var text = String(value === undefined || value === null ? "" : value).trim()
  return /^[0-9]+$/.test(text) ? parseInt(text, 10) : 0
}

// Logical size: pixels divided by scale, swapped for 90/270 degree transforms.
function logicalSize(m) {
  var scale = m.scale > 0 ? m.scale : 1
  var w = (m.width || 0) / scale, h = (m.height || 0) / scale
  return (m.transform || 0) % 2 === 1 ? { w: h, h: w } : { w: w, h: h }
}

function isInternal(m) {
  return /^(eDP|LVDS|DSI)-/.test(String(m.name || ""))
}

// Default order. Screens side by side (one row, judged by vertical overlap)
// go left to right, as they sit. Stacked screens (more than one row) put the
// built-in panel first, then the rest in reading order: rows top to bottom,
// each row left to right. options.order overrides: "layout" is plain reading
// order; a list of output names or "desc:" prefixes goes first, in that order,
// and any screen not listed follows in the default order.
function sortedMonitors(monitors, order) {
  var list = (monitors || []).filter(function(m) { return m && !m.disabled })
  list.sort(function(a, b) { return ((a.y || 0) - (b.y || 0)) || ((a.x || 0) - (b.x || 0)) })

  var rows = []
  list.forEach(function(m) {
    var top = m.y || 0
    var row = rows[rows.length - 1]
    if (row && top < row.end) {
      row.items.push(m)
      row.end = Math.max(row.end, top + logicalSize(m).h)
    } else {
      rows.push({ end: top + logicalSize(m).h, items: [m] })
    }
  })

  var reading = []
  rows.forEach(function(row) {
    row.items.sort(function(a, b) { return (a.x || 0) - (b.x || 0) })
    reading = reading.concat(row.items)
  })

  var ordered = reading
  if (order !== "layout" && rows.length > 1) {
    ordered = reading.filter(isInternal).concat(reading.filter(function(m) { return !isInternal(m) }))
  }

  // Settings reach the widget through QML properties, which hand a JSON list
  // over as an array-like sequence rather than a real Array.
  var list = Array.isArray(order) ? order
    : order && typeof order === "object" && typeof order.length === "number" ? Array.prototype.slice.call(order)
    : null
  if (list && list.length) {
    var first = []
    list.forEach(function(spec) {
      var name = resolveMonitor(spec, ordered)
      var m = ordered.filter(function(x) { return x.name === name })[0]
      if (m && first.indexOf(m) === -1) first.push(m)
    })
    ordered = first.concat(ordered.filter(function(m) { return first.indexOf(m) === -1 }))
  }
  return ordered
}

// A rule's monitor is an output name ("DP-1") or a description prefix
// ("desc:Dell Inc. DELL U3425WE"), as in Hyprland config.
function resolveMonitor(spec, monitors) {
  var text = String(spec || "")
  if (!text) return null
  if (text.indexOf("desc:") === 0) {
    var prefix = text.slice(5)
    for (var i = 0; i < monitors.length; i++) {
      if (String(monitors[i].description || "").indexOf(prefix) === 0) return monitors[i].name
    }
    return null
  }
  for (var j = 0; j < monitors.length; j++) {
    if (monitors[j].name === text) return text
  }
  return null
}

var SLOTS = 10

function blockOf(id) { return Math.floor((id - 1) / SLOTS) }
function slotOf(id) { return (id - 1) % SLOTS + 1 }

function perMonitorOn(setting, monitors, workspaces, rules, blocks) {
  if (setting === true || setting === false) return setting
  var pinned = rules.some(function(rule) { return numericId(rule && rule.workspaceString) > 0 })
  if (pinned) return false
  var withBlocks = monitors.filter(function(m) { return blocks[m.name] !== undefined }).length
  var high = workspaces.some(function(ws) { return ws && ws.id > SLOTS && String(ws.name) === String(ws.id) })
  return withBlocks >= 2 || high
}

// The block a monitor owns: Omarchy's record, else the block of what it shows.
function monitorBlock(m, blocks) {
  if (blocks[m.name] !== undefined) return blocks[m.name]
  var active = m.activeWorkspace ? m.activeWorkspace.id : 0
  return active > 0 ? blockOf(active) : 0
}

function layout(data, options) {
  var opts = options || {}
  var monitors = sortedMonitors(data && data.monitors, opts.order)
  var workspaces = (data && data.workspaces) || []
  var rules = (data && data.rules) || []
  var blocks = (data && data.blocks) || {}
  if (monitors.length === 0) return []
  var perMonitor = perMonitorOn(opts.perMonitor, monitors, workspaces, rules, blocks)

  var focused = monitors.filter(function(m) { return m.focused })[0] || monitors[0]
  var home = {}
  var byId = {}

  workspaces.forEach(function(ws) {
    if (!ws || !(ws.id > 0)) return
    byId[ws.id] = ws
    if (ws.monitor) home[ws.id] = ws.monitor
  })

  var numbered = 0
  rules.forEach(function(rule) {
    var id = numericId(rule && rule.workspaceString)
    if (id <= 0) return
    numbered++
    if (home[id]) return
    var name = resolveMonitor(rule.monitor, monitors)
    if (name) home[id] = name
  })

  var alwaysShow = opts.alwaysShow
  if (alwaysShow === undefined || alwaysShow === null) alwaysShow = numbered > 0 && !perMonitor ? 0 : 5
  if (!perMonitor) {
    for (var id = 1; id <= alwaysShow; id++) {
      if (!home[id]) home[id] = focused.name
    }
  }

  var specialsMode = opts.specials || "open"
  var specialLabels = opts.specialLabels || {}
  // Hyprland 0.57 stopped giving special workspaces a numeric id, so the
  // name alone says what is special.
  var specials = workspaces.filter(function(ws) {
    return ws && !(ws.id > 0) && String(ws.name || "").indexOf("special:") === 0
  })

  return monitors.map(function(m) {
    var active = m.activeWorkspace ? m.activeWorkspace.id : 0
    var openSpecial = specialsMode !== "hide" && m.specialWorkspace && m.specialWorkspace.name ? String(m.specialWorkspace.name) : ""
    var ids, block = 0
    if (perMonitor) {
      block = monitorBlock(m, blocks)
      var own = [], guests = []
      for (var n = 1; n <= Math.min(alwaysShow, SLOTS); n++) own.push(block * SLOTS + n)
      Object.keys(byId).map(Number).forEach(function(id) {
        if (blockOf(id) === block) { if (own.indexOf(id) === -1) own.push(id) }
        else if (home[id] === m.name) guests.push(id)
      })
      var up = function(a, b) { return a - b }
      ids = own.sort(up).concat(guests.sort(up))
    } else {
      ids = Object.keys(home)
        .map(Number)
        .filter(function(id) { return home[id] === m.name })
        .sort(function(a, b) { return a - b })
    }
    var cells = ids.map(function(id) {
      var ws = byId[id]
      var name = ws && ws.name !== undefined ? String(ws.name) : String(id)
      var numeric = name === String(id)
      var cell = {
        id: id,
        label: perMonitor && numeric ? (slotOf(id) === SLOTS ? "0" : String(slotOf(id)))
          : name !== "" ? name : String(id),
        special: false,
        // A special workspace drawn over this monitor takes the fill; the
        // workspace underneath keeps an outline ("under").
        shown: id === active && !openSpecial,
        under: id === active && !!openSpecial,
        occupied: !!ws && (ws.windows || 0) > 0
      }
      // Own slots go through Omarchy's o.workspaces.focus(slot, monitor),
      // which brings a slot back from another monitor first.
      if (perMonitor && numeric) {
        if (blockOf(id) === block) cell.slot = slotOf(id)
        else cell.guest = true
      }
      return cell
    })

    if (specialsMode !== "hide") {
      specials.forEach(function(ws) {
        var full = String(ws.name)
        var isOpenHere = full === openSpecial
        var belongsHere = specialsMode === "always" && ws.monitor === m.name && !openElsewhere(full, m.name, monitors)
        if (!isOpenHere && !belongsHere) return
        var short = full.slice("special:".length)
        var label = specialLabel(specialLabels[short], short)
        cells.push({
          id: typeof ws.id === "number" ? ws.id : full,
          name: short,
          label: label.label,
          invert: label.invert,
          special: true,
          shown: isOpenHere,
          under: false,
          occupied: (ws.windows || 0) > 0
        })
      })
    }

    return {
      monitor: m.name,
      focused: m.name === focused.name,
      workspaces: cells
    }
  })
}

// A special workspace that is open on one monitor is listed there only.
function openElsewhere(name, here, monitors) {
  return monitors.some(function(m) {
    return m.name !== here && m.specialWorkspace && m.specialWorkspace.name === name
  })
}

// Keep only this bar's own monitor ("own"), or every monitor ("all").
function forScreen(groups, screens, ownMonitor) {
  if (screens !== "own" || !ownMonitor) return groups
  var mine = groups.filter(function(g) { return g.monitor === ownMonitor })
  return mine.length > 0 ? mine : groups
}

if (typeof module !== "undefined") {
  module.exports = {
    forScreen: forScreen,
    openElsewhere: openElsewhere,
    layout: layout,
    isInternal: isInternal,
    perMonitorOn: perMonitorOn,
    numericId: numericId,
    specialLabel: specialLabel,
    sortedMonitors: sortedMonitors,
    resolveMonitor: resolveMonitor
  }
}
