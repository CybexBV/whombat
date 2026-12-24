/** One package's fix in one release of a Linux distribution, as its maker published it. */
export interface DistroFix {
  /** `ubuntu:noble`, `alpine:3.22`, `rhel:9`. */
  release: string;
  /** The source package, or the installed package itself when `binary`. */
  source: string;
  /** The first version without the problem. */
  fixed: string;
  /** Empty when the maker named none; `advisory` says which notice it is. */
  cves: string[];
  binary?: boolean;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  /** Only packages this maker built: an email domain for Ubuntu, the RPM vendor for Red Hat. */
  vendor?: string;
  /** The maker's notice: `USN-8000-1`, `RHSA-2026:1234`. */
  advisory?: string;
  /** Only an Ubuntu Pro subscription gets this fix. */
  pro?: boolean;
  /** An Ubuntu kernel's: only the newest installed kernel image counts, not its headers or tools. */
  kernel?: boolean;
  /**
   * Set for a fix in a module (RHEL 8 and 9 offer several versions of one thing side by side): how the versions of
   * that module start (`22`, `8.3`), or empty when the module has only one.
   */
  module?: string;
}

/** A distribution's list as read, with what the next read needs to ask only for changes. Plain JSON. */
export interface DistroRead {
  release: string;
  fixes: DistroFix[];
  /** ETags or dates by address, and for Red Hat's list by date `full` and `upTo`. */
  cursor: Record<string, string>;
}

export class DistroError extends Error {}
