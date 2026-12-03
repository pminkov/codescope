// Find an element that can be absent from the current view.
export function findElement<T extends Element = HTMLElement>(
  selector: string, root: ParentNode = document,
): T | null {
  return root.querySelector<T>(selector);
}

// Access markup required by the page or by the currently rendered view.
export function requireElement<T extends Element = HTMLElement>(
  selector: string, root: ParentNode = document,
): T {
  const element = findElement<T>(selector, root);
  if (!element) throw new Error(`Missing page element: ${selector}`);
  return element;
}

// Read rejection text without assuming every thrown value is an Error.
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
