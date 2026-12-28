// Notes from a phone on the same Wi-Fi, for `taglio watch --lan`.
//
// A note becomes an instruction to Claude, and anyone on the Wi-Fi can reach
// an open port, so being on the network isn't enough. A device pairs first:
//
// 1. Its page asks to connect (POST /pair), and the watch prints a six digit
//    code in the terminal. The code works once, for five minutes, and only
//    from the address that asked for it.
// 2. The person types the code on the device, which gets a random key of its
//    own. Every request after that carries the key.
//
// .taglio/devices.json holds only a SHA-256 hash of each key, so reading the
// file doesn't let anyone in. A key lasts 30 days, and `taglio devices remove`
// ends it at once.
//
// The traffic is plain HTTP, as the dev server's own is, so someone who can
// read the network's traffic could copy a key. README.md says so.

import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const MINUTE = 60 * 1000
const CODE_LASTS = 5 * MINUTE
const KEY_LASTS = 30 * 24 * 60 * MINUTE
const HOUR = 60 * MINUTE
const TRIES = 5 // for each code
// In the last hour, from one address and from all of them. One device's
// guessing doesn't keep the others from pairing, and nobody can fill the
// terminal with codes.
const WRONG = { each: 10, all: 100 }
const CODES = { each: 5, all: 30 }

const hash = (text) => createHash('sha256').update(text).digest()

const devicesFile = (root) => path.join(root, '.taglio', 'devices.json')

export function devices(root, now = Date.now()) {
  try {
    const list = JSON.parse(fs.readFileSync(devicesFile(root), 'utf8'))
    return Array.isArray(list) ? list.filter((d) => typeof d?.hash === 'string' && now - Date.parse(d.at) < KEY_LASTS) : []
  } catch {
    return []
  }
}

// Changes the list with nobody else changing it meanwhile, so a device removed
// in one terminal can't come back when another pairs in the same moment.
function changeDevices(root, change) {
  const file = devicesFile(root)
  const lock = `${file}.lock`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  for (let waited = 0; ; waited += 10) {
    try {
      fs.mkdirSync(lock)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      // Left behind by a process that was stopped. Nobody holds it this long.
      if (waited >= 2000) break
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try {
    const draft = `${file}.${process.pid}`
    fs.writeFileSync(draft, JSON.stringify(change(devices(root)), null, 2), { mode: 0o600 })
    fs.renameSync(draft, file)
  } finally {
    fs.rmSync(lock, { recursive: true, force: true })
  }
}

// Removes one device, or all of them. Returns how many went.
export function removeDevice(root, id) {
  const goes = (d) => id === 'all' || d.id === id
  if (!devices(root).some(goes)) return 0
  let gone = 0
  changeDevices(root, (list) => {
    gone = list.filter(goes).length
    return list.filter((d) => !goes(d))
  })
  return gone
}

// One of these names and never the browser's own words, since the name is
// printed where Claude reads it and anyone on the network can ask to pair.
export function deviceName(agent = '') {
  for (const name of ['iPhone', 'iPad', 'Android', 'Macintosh', 'Windows', 'Linux']) {
    if (agent.includes(name)) return { Android: 'Android device', Macintosh: 'Mac or iPad', Windows: 'Windows computer', Linux: 'Linux computer' }[name] || name
  }
  return 'device'
}

export function createPairing({ root, onCode = () => {}, onPaired = () => {}, now = Date.now }) {
  const pending = new Map() // address -> { code, tries, until }
  let issued = [] // { address, at }
  let wrong = []
  const recent = (list) => list.filter((one) => now() - one.at < HOUR)
  const over = (list, limit, address) => list.length >= limit.all || list.filter((one) => one.address === address).length >= limit.each

  return {
    // Prints a new code for the device at `address`.
    ask(address, agent) {
      wrong = recent(wrong)
      issued = recent(issued)
      // Asked again right away, as when the box was closed and opened. The code
      // in the terminal still works.
      const asked = pending.get(address)
      if (asked && now() - asked.at < MINUTE / 2) return { status: 200 }
      if (over(wrong, WRONG, address)) return { status: 429, error: 'Too many wrong codes. Try again in an hour, or restart taglio watch.' }
      if (over(issued, CODES, address)) return { status: 429, error: 'Too many codes. Try again in an hour, or restart taglio watch.' }
      issued.push({ address, at: now() })
      const code = String(randomInt(1e6)).padStart(6, '0')
      pending.set(address, { code, tries: TRIES, at: now(), until: now() + CODE_LASTS })
      onCode({ code, device: deviceName(agent), address })
      return { status: 200 }
    },

    // Trades the right code for a key.
    answer(address, code, agent) {
      const asked = pending.get(address)
      if (!asked || asked.until < now()) {
        pending.delete(address)
        return { status: 410, error: 'That code has run out. Ask for a new one.' }
      }
      if (!timingSafeEqual(hash(String(code)), hash(asked.code))) {
        wrong.push({ address, at: now() })
        if (--asked.tries > 0) return { status: 403, error: 'Wrong code' }
        pending.delete(address)
        return { status: 410, error: 'Wrong code too many times. Ask for a new one.' }
      }
      pending.delete(address)
      const token = randomBytes(32).toString('base64url')
      const device = { id: randomBytes(4).toString('hex'), name: deviceName(agent), at: new Date(now()).toISOString() }
      changeDevices(root, (list) => [...list, { ...device, hash: hash(token).toString('hex') }])
      onPaired({ device: device.name, id: device.id, address })
      return { status: 200, token }
    },

    // The device a request's key belongs to, or null. Read from the file each
    // time, so a removed device is out at once.
    device(authorization) {
      const token = /^Bearer ([\w-]{43})$/.exec(authorization || '')?.[1]
      if (!token) return null
      const given = hash(token)
      return devices(root, now()).find((d) => {
        const known = Buffer.from(d.hash, 'hex')
        return known.length === given.length && timingSafeEqual(known, given)
      }) || null
    }
  }
}

// A VPN or a virtual machine's network isn't the Wi-Fi. Only the name tells, so
// this knows the common ones, and a VPN named something else gets through.
const VIRTUAL = /^(utun|tun|tap|wg|wt|ppp|ipsec|zt|gpd|nordlynx|docker|podman|br-|bridge|cni|lxc|lxd|veth|virbr|vmnet|vboxnet)|vEthernet|vmware|virtualbox|vpn|wireguard|tailscale|zerotier/i
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/

// This computer's addresses on its Wi-Fi and wired networks.
export const lanAddresses = (interfaces = os.networkInterfaces()) =>
  Object.entries(interfaces)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => list)
    .filter((a) => (a.family === 'IPv4' || a.family === 4) && !a.internal && a.cidr && PRIVATE.test(a.address))
    .map(({ address, cidr }) => ({ address, cidr }))

// This Mac's name on the network, which stays the same when its address
// changes. Lower case, as browsers write it. Null on other systems.
export function localName() {
  if (process.platform !== 'darwin') return null
  try {
    const name = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 3000 }).trim()
    return name ? `${name.toLowerCase()}.local` : null
  } catch {
    return null
  }
}

// The names other devices can use for this computer.
export const ownNames = () => [localName(), `${os.hostname().toLowerCase().replace(/\.local$/, '')}.local`].filter(Boolean)

// True when `remote` is on the network that `cidr` describes.
export function sameNetwork(remote, cidr) {
  const [address, bits] = cidr.split('/')
  const network = new net.BlockList()
  network.addSubnet(address, Number(bits), 'ipv4')
  const ip = String(remote).replace(/^::ffff:/, '')
  return net.isIPv4(ip) && network.check(ip, 'ipv4')
}

// Listens on each of the computer's own addresses, not on 0.0.0.0, which
// would take in VPNs as well. It looks again every five seconds, because the
// address changes with the network.
export function listenOnLan({ port, make, addresses = lanAddresses, onChange = () => {}, onError = () => {}, every = 5000 }) {
  const open = new Map() // cidr -> server
  const complained = new Set()
  let told = null
  const tell = () => {
    const now = [...open.values()].filter((s) => s.listening).map((s) => s.address().address).sort()
    if (now.join() !== told) onChange(now)
    told = now.join()
  }
  const look = () => {
    const wanted = new Map(addresses().map((a) => [a.cidr, a.address]))
    for (const [cidr, server] of open) {
      if (wanted.has(cidr)) continue
      open.delete(cidr)
      server.close()
      server.closeAllConnections?.()
      tell()
    }
    if (!wanted.size) tell()
    for (const [cidr, address] of wanted) {
      if (open.has(cidr)) continue
      const server = make()
      server.maxConnections = 128
      server.headersTimeout = 10 * 1000
      server.requestTimeout = MINUTE
      const from = new Map() // address -> open connections
      // Before anything is read. Another network can sometimes route here.
      server.on('connection', (socket) => {
        const remote = socket.remoteAddress
        const count = (from.get(remote) || 0) + 1
        // A browser opens six at most, so 16 leaves room for two of them.
        if (!sameNetwork(remote, cidr) || count > 16) return socket.destroy()
        from.set(remote, count)
        socket.on('close', () => (from.get(remote) > 1 ? from.set(remote, from.get(remote) - 1) : from.delete(remote)))
      })
      server.on('error', (error) => {
        if (open.get(cidr) === server) open.delete(cidr) // tried again next time
        if (!complained.has(cidr)) onError(address, error)
        complained.add(cidr)
      })
      open.set(cidr, server)
      server.listen(port, address, () => {
        complained.delete(cidr)
        tell()
      })
    }
  }
  look()
  const timer = setInterval(look, every)
  return {
    close() {
      clearInterval(timer)
      for (const server of open.values()) {
        server.close()
        server.closeAllConnections?.()
      }
      open.clear()
    }
  }
}
