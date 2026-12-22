/** The settings of the dashboard. It holds no secret: it only knows where the API is. */
export const webSettings = () => ({
  apiUrl: process.env.HIRZ_API_URL ?? "http://localhost:4000",
  development: process.env.NODE_ENV === "development",
});
