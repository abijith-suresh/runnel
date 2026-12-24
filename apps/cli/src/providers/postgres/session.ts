/** A client that works for a script, as its process tells the server. */
export type Session = {
  db: string;
  /** Unique. The database knows the client by it. */
  application: string;
  /** What BACKEND said, or an empty string. */
  backend: string;
};

export const writeSession = ({ db, application, backend }: Session) =>
  JSON.stringify([db, application, backend]);

export function readSession(id: string): Session {
  const [db, application, backend] = JSON.parse(id);
  return { db, application, backend };
}
