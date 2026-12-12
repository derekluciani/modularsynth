import { vi } from "vite-plus/test";

export function fakePort(id: string, name = `Controller ${id}`) {
  let listener: ((event: { data: Uint8Array }) => void) | null = null;
  const port = {
    id,
    name,
    state: "connected",
    connection: "closed",
    onListen: vi.fn<() => void>(),
    get onmidimessage() {
      return listener;
    },
    set onmidimessage(handler) {
      listener = handler;
      if (handler) {
        this.connection = "open"; // Setting the handler implicitly opens the port.
        this.onListen();
      }
    },
    open: vi.fn(() => {
      port.connection = "open";
      return Promise.resolve();
    }),
    close: vi.fn(() => {
      port.connection = "closed";
      return Promise.resolve();
    }),
    send(data: Uint8Array) {
      if (this.connection === "open") listener?.({ data });
    },
  };
  return port;
}
