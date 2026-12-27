export const ZQ_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,16}$/;
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/;

export const differences = {
  name: 'Printer name',
  menu: 'Right button',
  code: 'Address QR',
  media: 'Label size or gaps',
  radio: 'Radio, region or band',
  wifi: 'Wi-Fi network or security',
  ip: 'Wi-Fi addressing',
  profile: 'Profile missing on host',
} as const;

export const zebraProblems = {
  offline: 'No answer. Check the cradle, address and port 9100. If the address changed, scan it again.',
  identity: 'The printer or its address changed. Check its serial number and scan the current address.',
  unlisted: 'This address is not on the print host’s list. Check printerNetworks there, then try again.',
  model: 'Setup needs a networked ZQ610 or ZQ610 Plus with a 203 dpi head.',
  profile: 'Check the named profile and address limits on the print host.',
  secret: 'Enter a fresh Wi-Fi password and try again.',
  wired: 'Place the printer in a powered Ethernet cradle before changing Wi-Fi.',
  radio: 'Check the WLAN radio, region and Protected Mode in Zebra Setup Utilities.',
  sae: 'WPA3 needs a Wi-Fi 6 radio and Link-OS 6.8 or later. No downgrade was made.',
  backup: 'Could not safely back up or restore this printer. Check the state folder and original settings on the host.',
  files: 'The setup filenames are in use or the printer directory could not be read. Back up the files first.',
  verify: 'Readback did not match. Keep the printer docked, check the settings and retry or restore.',
  conflict: 'This address or serial number is already assigned. Check the printer list.',
  expired: 'The print host did not finish in time. Check the printer before sending again.',
} as const;

export type ZebraProblem = keyof typeof zebraProblems;
export type Difference = keyof typeof differences;

export interface ZebraStatus {
  serial: string;
  model: string;
  firmware: string;
  linkOs: string;
  address: string;
  network: 'ethernet' | 'wifi' | 'unknown';
  battery: number | null;
  signal: number | null;
  paper: 'loaded' | 'out' | 'unknown';
  managed: boolean;
  restorePassword: boolean;
  profile: string | null;
  waitingSince: number | null;
  drift: Difference[];
}

export interface ZebraHost {
  id: number;
  name: string;
  profiles: string[];
  publicKey: string | null;
  online: boolean;
}

export interface ZebraPrinter extends ZebraStatus {
  id: number;
  daemonId: number;
  name: string;
  seenAt: number;
}

export interface ZebraFleet {
  hosts: ZebraHost[];
  printers: ZebraPrinter[];
}

export type ZebraRequest =
  | { action: 'inspect'; address: string }
  | { action: 'apply'; address: string; serial: string; name: string; profile: string | null; replace: boolean }
  | { action: 'restore' | 'resend'; address: string; serial: string };

export interface ZebraTask {
  id: string;
  request: ZebraRequest;
  sealed: string | null;
}

export type ZebraResult = { status: ZebraStatus } | { problem: ZebraProblem };

export const passwordLabel = (request: ZebraRequest) =>
  new TextEncoder().encode(JSON.stringify([request.action, request.address, 'serial' in request && request.serial,
    request.action === 'apply' && request.profile, request.action === 'apply' && request.name]));
