import {
  DescribeInstancesCommand,
  EC2Client,
  StartInstancesCommand,
  StopInstancesCommand,
  type InstanceStateName,
} from "@aws-sdk/client-ec2";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { DomainError } from "../domain/workflow";

export type WorkerHostState = InstanceStateName | "unconfigured";

export async function workerHost(enabled?: boolean): Promise<WorkerHostState> {
  const id = process.env.WORKER_HOST_INSTANCE_ID;
  const region = process.env.WORKER_HOST_REGION;
  const roleArn = process.env.WORKER_HOST_ROLE_ARN;
  const accessKeyId = process.env.WORKER_HOST_ACCESS_KEY_ID;
  const secretAccessKey = process.env.WORKER_HOST_SECRET_ACCESS_KEY;
  const credentials =
    accessKeyId && secretAccessKey
      ? { accessKeyId, secretAccessKey }
      : roleArn && region
        ? awsCredentialsProvider({ roleArn, clientConfig: { region } })
        : undefined;
  if (!id || !region || !credentials) {
    if (enabled === undefined) return "unconfigured";
    throw new DomainError("Worker host controls are not configured.", 503);
  }

  const client = new EC2Client({ region, credentials, maxAttempts: 2 });
  const options = { abortSignal: AbortSignal.timeout(10_000) };
  const target = { InstanceIds: [id] };
  try {
    const response = await client.send(
      new DescribeInstancesCommand(target),
      options,
    );
    const state = response.Reservations?.flatMap(
      ({ Instances }) => Instances ?? [],
    ).find((instance) => instance.InstanceId === id)?.State?.Name;
    if (!state)
      throw new DomainError("AWS did not report the worker host state.", 503);
    if (enabled === undefined) return state;

    if (state === "pending" || state === "stopping") {
      throw new DomainError(
        "Wait for the worker host to finish changing state.",
        409,
      );
    }
    if (state !== "running" && state !== "stopped") {
      throw new DomainError("The worker host is unavailable.", 409);
    }
    if (enabled && state === "stopped") {
      const started = await client.send(
        new StartInstancesCommand(target),
        options,
      );
      return started.StartingInstances?.[0]?.CurrentState?.Name ?? "pending";
    }
    if (!enabled && state === "running") {
      const stopped = await client.send(
        new StopInstancesCommand(target),
        options,
      );
      return stopped.StoppingInstances?.[0]?.CurrentState?.Name ?? "stopping";
    }
    return state;
  } finally {
    client.destroy();
  }
}
