import type { ErrorKind, PanelRequest, PanelResponse } from '@pagenote/shared/messages';

/** Carries the worker's error `kind` across the message boundary so the panel
 *  can render the right recovery UI instead of a bare string. */
export class PanelError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind = 'generic',
  ) {
    super(message);
    this.name = 'PanelError';
  }
}

export async function send<T>(request: PanelRequest): Promise<T> {
  const response = (await chrome.runtime.sendMessage(request)) as PanelResponse<T> | undefined;
  if (!response) throw new PanelError('The extension background did not respond.');
  if (!response.ok) throw new PanelError(response.error, response.kind);
  return response.data;
}
