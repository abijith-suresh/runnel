/** A client that works for a script, as its process tells the server. */
export type Session = {
  db: string;
  /** The comment in every statement of the run. Unique. */
  mark: string;
  /**
   * What a request to cancel needs. It allows nothing else, but it belongs in no log, no error and
   * no reply all the same.
   */
  key: { processID: number; secretKey: number; tls: boolean };
};

export const writeSession = (session: Session) => JSON.stringify(session);
export const readSession = (id: string): Session => JSON.parse(id);
