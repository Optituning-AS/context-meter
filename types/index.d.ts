export type Segment = { name: string; tokens: number; color: string }

export type Reading = {
  used: number
  max: number
  percent: number
  segments: Segment[]
}

// One repo (or plain folder) the session works in.
export type Chip = {
  name: string
  kind: 'repo' | 'folder'
  // The branch, or the short commit when detached; null for a plain folder.
  branch: string | null
  isWorktree: boolean
  isDetached: boolean
  // Uncommitted changes to tracked files.
  isDirty: boolean
}

// A server listening on a port, run from inside one of the session's folders or repos.
export type Server = {
  // A short name from its command: next, vite, expo.
  name: string
  ports: number[]
  // The folder it runs in.
  folder: string
}

// Where the session runs, and what it works in.
export type Place = {
  env: 'local' | 'remote' | 'cloud'
  // The machine's short name, for a remote (SSH) session.
  host: string | null
  chips: Chip[]
  servers: Server[]
}

declare module 'claude-code' {
  interface PluginState {
    'context-meter': {
      reading: Shaped<Reading | null>
      isHidden: boolean
      // The second line is showing.
      isExpanded: boolean
      place: Shaped<Place | null>
      // Extra folders read from the session's environment block, kept across reloads.
      extraFolders: string[]
    }
  }
}
