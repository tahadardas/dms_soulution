/**
 * Appends a query string to a path using URLSearchParams.
 * @param path The route path (e.g. '/pos/sessions/active')
 * @param params An object containing key-value pairs or an existing URLSearchParams instance
 */
export function withQuery(
    path: string,
    params?: Record<string, string | number | boolean | undefined | null> | URLSearchParams
): string {
    if (!params) return path;

    let searchParams: URLSearchParams;
    if (params instanceof URLSearchParams) {
        searchParams = params;
    } else {
        searchParams = new URLSearchParams();
        Object.entries(params).forEach(([key, value]) => {
            if (value !== undefined && value !== null) {
                searchParams.set(key, String(value));
            }
        });
    }

    const queryString = searchParams.toString();
    if (!queryString) return path;

    const hasQuery = path.includes('?');
    return `${path}${hasQuery ? '&' : '?'}${queryString}`;
}
