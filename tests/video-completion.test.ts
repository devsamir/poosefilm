import { execFileSync, spawnSync } from "node:child_process";
import { beforeEach, expect, it, vi } from "vitest";

import { completeOrderFile } from "~/services/order-files.server";

const { getOrderByCode, findUnique, transaction, r2 } = vi.hoisted(() => ({
  getOrderByCode: vi.fn(), findUnique: vi.fn(), transaction: vi.fn(),
  r2: { assertObjectExists: vi.fn(), getObjectBuffer: vi.fn(), putObject: vi.fn(), deleteObjectIfPresent: vi.fn() },
}));
vi.mock("~/services/orders.server", () => ({ getOrderByCode }));
vi.mock("~/services/prisma.server", () => ({ prisma: { orderFile: { findUnique }, $transaction: transaction } }));
vi.mock("~/services/r2.server", () => r2);

const user = { id: 1, name: "Staff", email: "staff@example.test", role: "STAFF" as const, isActive: true };
const order = { id: 9, code: "PB", status: "READY", filterSnapshots: [], files: [] };
const input = { orderCode: "PB", key: "orders/PB/uuid-webcam.webm", originalName: "webcam.webm", contentType: "video/webm", sizeBytes: 20 };
const saved = { id: 17, storageKey: input.key + ".mp4" };

beforeEach(() => vi.resetAllMocks());

it.each(["video/webm", "video/mp4"])("returns the original file after a lost %s completion response", async (contentType) => {
  const storageKey = contentType === "video/webm" ? saved.storageKey : input.key;
  const file = { ...saved, storageKey };
  getOrderByCode.mockResolvedValue({ ...order, files: [file] });
  expect(await completeOrderFile({ ...input, contentType }, user)).toEqual(file);
  expect(r2.assertObjectExists).not.toHaveBeenCalled();
  expect(r2.getObjectBuffer).not.toHaveBeenCalled();
});

it("recovers when a concurrent completion committed and removed the WebM source", async () => {
  getOrderByCode.mockResolvedValue(order);
  r2.getObjectBuffer.mockRejectedValue(new Error("source no longer exists"));
  findUnique.mockResolvedValue(saved);
  expect(await completeOrderFile(input, user)).toEqual(saved);
  expect(findUnique).toHaveBeenCalledWith({ where: { orderId_storageKey: { orderId: 9, storageKey: saved.storageKey } } });
});

it("propagates storage errors when no completed file exists", async () => {
  getOrderByCode.mockResolvedValue(order);
  r2.getObjectBuffer.mockRejectedValue(new Error("storage offline"));
  findUnique.mockResolvedValue(null);
  await expect(completeOrderFile(input, user)).rejects.toThrow("storage offline");
});

const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const hasFfmpeg = spawnSync(ffmpeg, ["-version"], { windowsHide: true }).status === 0;

it.skipIf(!hasFfmpeg)("converts a portrait WebM and removes its source only after recording the MP4 in the order", async () => {
  const source = execFileSync(ffmpeg, [
    "-v", "error", "-f", "lavfi", "-i", "color=size=1200x1920:rate=5", "-t", "0.2",
    "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-f", "webm", "pipe:1",
  ], { windowsHide: true });
  getOrderByCode.mockResolvedValue({ ...order, status: "WAITING_UPLOAD" });
  r2.getObjectBuffer.mockResolvedValue(source);
  r2.deleteObjectIfPresent.mockResolvedValue(undefined);
  const create = vi.fn().mockResolvedValue(saved);
  const updateMany = vi.fn();
  transaction.mockImplementation((work) => work({ orderFile: { create }, order: { updateMany } }));

  expect(await completeOrderFile({ ...input, sizeBytes: source.length }, user)).toEqual(saved);
  const { key, body, contentType } = r2.putObject.mock.calls[0][0];
  expect(key).toBe(saved.storageKey);
  expect(contentType).toBe("video/mp4");
  expect(body.toString("ascii", 4, 8)).toBe("ftyp");
  expect(create.mock.calls[0][0].data).toMatchObject({
    originalName: "webcam.mp4", storageKey: key, sizeBytes: BigInt(body.length), mediaType: "VIDEO",
  });
  expect(updateMany).toHaveBeenCalledWith({ where: { id: 9, status: "WAITING_UPLOAD" }, data: { status: "READY" } });
  expect(r2.deleteObjectIfPresent).toHaveBeenCalledWith(input.key);
  expect(create.mock.invocationCallOrder[0]).toBeLessThan(r2.deleteObjectIfPresent.mock.invocationCallOrder[0]);
}, 30_000);
