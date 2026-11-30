import { afterEach, expect, it, vi } from "vitest";
import { createOrderUpload } from "~/utils/order-upload";

afterEach(() => vi.unstubAllGlobals());

it("keeps the uploaded key after a failed confirmation and accepts only a confirmed file", async () => {
  const file = new File(["recording"], "webcam.webm", { type: "video/webm" });
  const requests = vi.fn()
    .mockResolvedValueOnce(Response.json({ key: "orders/PB/video", uploadUrl: "https://storage.invalid/video" }))
    .mockResolvedValueOnce(new Response("<html>Login</html>", { headers: { "Content-Type": "text/html" } }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ file: { id: 1 } }));
  vi.stubGlobal("fetch", requests);
  const put = vi.fn().mockResolvedValue(undefined);
  const progress = vi.fn();
  const upload = createOrderUpload("PB", file, put);

  await expect(upload(progress)).rejects.toThrow();
  await expect(upload(progress)).rejects.toThrow();
  await upload(progress);

  expect(put).toHaveBeenCalledTimes(1);
  expect(requests.mock.calls.map(([url]) => url)).toEqual([
    "/api/orders/PB/presign", ...Array(3).fill("/api/orders/PB/files/complete"),
  ]);
  for (const [, request] of requests.mock.calls.slice(1)) {
    expect(JSON.parse(request.body).key).toBe("orders/PB/video");
  }
  expect(progress).toHaveBeenCalledWith("FINALIZING", 100);
});

it("retries the original recording when sending the file to storage failed", async () => {
  const file = new File(["recording"], "webcam.mp4", { type: "video/mp4" });
  const presign = () => Response.json({ key: "key", uploadUrl: "https://storage.invalid/video" });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(presign()).mockResolvedValueOnce(presign())
    .mockResolvedValueOnce(Response.json({ file: { id: 2 } })));
  const put = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
  const upload = createOrderUpload("PB", file, put);

  await expect(upload(vi.fn())).rejects.toThrow("offline");
  await upload(vi.fn());
  expect(put.mock.calls.map(([, body]) => body)).toEqual([file, file]);
});
