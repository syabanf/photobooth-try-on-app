/** The parts of a request these checks read, so tests can pass plain objects. */
interface Req {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string; localPort?: number };
}

export function sameSite(req: Req): boolean;
export function clientAddress(req: Req): string;
export function privateIPv4(address?: string): boolean;
export function fromBoothComputer(req: Req): boolean;
export function fromBoothNetwork(req: Req): boolean;
