/** Browser storage for preferences. It can be full or switched off, and everything works without it. */
export function stored(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
export function store(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* Storage is optional. */ } }
