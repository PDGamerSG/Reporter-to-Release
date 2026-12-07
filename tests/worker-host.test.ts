import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  StartInstancesCommand,
  StopInstancesCommand,
} from "@aws-sdk/client-ec2";
import { workerHost } from "@/lib/integrations/worker-host";

const send = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/client-ec2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aws-sdk/client-ec2")>()),
  EC2Client: class {
    send = send;
    destroy() {}
  },
}));

const instanceId = "i-0123456789abcdef0";
const described = (state: string) => ({
  Reservations: [
    { Instances: [{ InstanceId: instanceId, State: { Name: state } }] },
  ],
});

beforeEach(() => {
  send.mockReset();
  vi.stubEnv("WORKER_HOST_INSTANCE_ID", instanceId);
  vi.stubEnv("WORKER_HOST_REGION", "ap-southeast-2");
  vi.stubEnv("WORKER_HOST_ACCESS_KEY_ID", "test-access-key");
  vi.stubEnv("WORKER_HOST_SECRET_ACCESS_KEY", "test-secret-key");
});
afterEach(() => vi.unstubAllEnvs());

it("returns the actual state and accepts an already fulfilled request without another command", async () => {
  send.mockResolvedValue(described("stopped"));
  expect(await workerHost()).toBe("stopped");
  expect(await workerHost(false)).toBe("stopped");
  expect(send).toHaveBeenCalledTimes(2);
});

it("can stop a running worker host and start it again after it has stopped", async () => {
  send
    .mockResolvedValueOnce(described("running"))
    .mockResolvedValueOnce({
      StoppingInstances: [{ CurrentState: { Name: "stopping" } }],
    })
    .mockResolvedValueOnce(described("stopped"))
    .mockResolvedValueOnce({
      StartingInstances: [{ CurrentState: { Name: "pending" } }],
    });
  expect(await workerHost(false)).toBe("stopping");
  expect(send.mock.calls[1][0]).toBeInstanceOf(StopInstancesCommand);
  expect(send.mock.calls[1][0].input.InstanceIds).toEqual([instanceId]);
  expect(await workerHost(true)).toBe("pending");
  expect(send.mock.calls[3][0]).toBeInstanceOf(StartInstancesCommand);
  expect(send.mock.calls[3][0].input.InstanceIds).toEqual([instanceId]);
});

it("will not reverse an operation that is already underway", async () => {
  send.mockResolvedValue(described("stopping"));
  await expect(workerHost(true)).rejects.toMatchObject({ status: 409 });
  expect(send).toHaveBeenCalledTimes(1);
});
