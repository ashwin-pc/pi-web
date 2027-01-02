/** Read the public message, not the JSON transport envelope, on failed requests. */
export async function responseErrorMessage(response: Response, fallback = 'Request failed'): Promise<string> {
  const text = await response.text();
  try {
    const data: unknown = JSON.parse(text);
    if (data && typeof data === 'object') {
      const error = (data as { error?: unknown }).error;
      if (typeof error === 'string' && error.trim()) return error;
    }
    return `${fallback} (${response.status})`;
  } catch { return text.trim() || `${fallback} (${response.status})`; }
}
