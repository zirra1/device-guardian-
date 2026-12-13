import { describe, it, expect } from "vitest";
import { prisma } from "../src/config/database.js";
import { ACK_TIMEOUT_MS, MAX_DELIVERY_ATTEMPTS } from "../src/services/commandService.js";
import { useTestEnv } from "./helpers.js";

const { owner, enrolled, advance } = useTestEnv();

const poll = async (agent) => (await agent.get("/api/agent/commands")).body.commands;

describe("re-delivery of commands the device never answered", () => {
  it("doesn't re-send before the timeout", async () => {
    const o = await owner("early");
    const { device, agent } = await enrolled(o);
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCK" });

    expect(await poll(agent)).toHaveLength(1);
    advance(ACK_TIMEOUT_MS - 1000);
    expect(await poll(agent)).toEqual([]);
  });

  it("re-sends after the timeout, numbering each attempt", async () => {
    const o = await owner("resend");
    const { device, agent } = await enrolled(o);
    await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCK" });

    const [first] = await poll(agent);
    expect(first.attempt).toBe(1);

    advance(ACK_TIMEOUT_MS + 1000); // device crashed, never reported
    const [second] = await poll(agent);
    expect(second.id).toBe(first.id);
    expect(second.attempt).toBe(2);

    // The re-sent command can still be completed normally.
    const done = await agent.post(`/api/agent/commands/${first.id}/result`, { status: "SUCCEEDED" });
    expect(done.status).toBe(200);
    expect(done.body.command.deliveryAttempts).toBe(2);
  });

  it(`gives up after ${MAX_DELIVERY_ATTEMPTS} attempts and marks the command FAILED`, async () => {
    const o = await owner("giveup");
    const { device, agent } = await enrolled(o);
    const { body } = await o.api.post(`/api/devices/${device.id}/commands`, { type: "LOCK" });

    for (let i = 1; i <= MAX_DELIVERY_ATTEMPTS; i++) {
      const [c] = await poll(agent);
      expect(c.attempt).toBe(i);
      advance(ACK_TIMEOUT_MS + 1000);
    }
    expect(await poll(agent)).toEqual([]);

    const row = await prisma.command.findUnique({ where: { id: body.command.id } });
    expect(row.status).toBe("FAILED");
    expect(row.result.error).toBe("no_result_from_device");

    // A late answer is refused; the dashboard already shows FAILED.
    const late = await agent.post(`/api/agent/commands/${row.id}/result`, { status: "SUCCEEDED" });
    expect(late.status).toBe(409);
  });

  it("marks an unanswered command FAILED once it expires, instead of re-sending", async () => {
    const o = await owner("expire-delivered");
    const { device, agent } = await enrolled(o);
    const { body } = await o.api.post(`/api/devices/${device.id}/commands`, { type: "ALARM", expiresInMinutes: 3 });

    await poll(agent);
    advance(ACK_TIMEOUT_MS + 1000); // past the timeout AND past expiry
    expect(await poll(agent)).toEqual([]);

    const list = (await o.api.get(`/api/devices/${device.id}/commands`)).body.commands;
    expect(list.find((c) => c.id === body.command.id).status).toBe("FAILED");
  });
});
