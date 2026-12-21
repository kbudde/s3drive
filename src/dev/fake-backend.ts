import type { ByteRange, DriveBackend, DriveEntry, EntryType, S3Metadata, UploadSource } from '../drive/backend';

type FakeNode = {
  uid: string;
  parentUid?: string;
  name: string;
  type: EntryType;
  content: Uint8Array;
  metadata: S3Metadata;
  mediaType?: string;
  modificationTime: Date;
};

/**
 * In-memory DriveBackend used by unit and integration tests.
 */
export class FakeDriveBackend implements DriveBackend {
  /** Parent UIDs read through listChildren, useful to assert traversal scope. */
  readonly listChildrenCalls: string[] = [];
  private readonly nodes = new Map<string, FakeNode>();
  private counter = 0;
  private readonly rootUid = 'root';

  constructor() {
    this.nodes.set(this.rootUid, {
      uid: this.rootUid,
      name: '',
      type: 'folder',
      content: new Uint8Array(),
      metadata: {},
      modificationTime: new Date('2026-01-01T00:00:00Z'),
    });
  }

  async init(): Promise<void> {}

  getRootUid(): string {
    return this.rootUid;
  }

  async *listBuckets(): AsyncIterable<DriveEntry> {
    for await (const child of this.listChildren(this.rootUid)) {
      if (child.type === 'folder') {
        yield child;
      }
    }
  }

  async getBucket(name: string): Promise<DriveEntry | undefined> {
    const child = this.findChild(this.rootUid, name);
    return child?.type === 'folder' ? toEntry(child) : undefined;
  }

  async createBucket(name: string): Promise<DriveEntry> {
    return this.createFolder(this.rootUid, name);
  }

  async deleteBucket(name: string): Promise<void> {
    const bucket = this.findChild(this.rootUid, name);
    if (bucket) {
      this.removeTree(bucket.uid);
    }
  }

  async *listChildren(parentUid: string): AsyncIterable<DriveEntry> {
    this.listChildrenCalls.push(parentUid);
    for (const node of this.nodes.values()) {
      if (node.parentUid === parentUid) {
        yield toEntry(node);
      }
    }
  }

  async getChild(parentUid: string, name: string): Promise<DriveEntry | undefined> {
    const child = this.findChild(parentUid, name);
    return child ? toEntry(child) : undefined;
  }

  async getNode(uid: string): Promise<DriveEntry | undefined> {
    const node = this.nodes.get(uid);
    return node ? toEntry(node) : undefined;
  }

  async createFolder(parentUid: string, name: string): Promise<DriveEntry> {
    this.requireUnique(parentUid, name);
    const node: FakeNode = {
      uid: this.nextUid(),
      parentUid,
      name,
      type: 'folder',
      content: new Uint8Array(),
      metadata: {},
      modificationTime: new Date(),
    };
    this.nodes.set(node.uid, node);
    return toEntry(node);
  }

  async uploadFile(
    parentUid: string,
    name: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry> {
    this.requireUnique(parentUid, name);
    const content = await readAll(source.stream);
    const node: FakeNode = {
      uid: this.nextUid(),
      parentUid,
      name,
      type: 'file',
      content,
      metadata,
      mediaType: metadata.contentType,
      modificationTime: modificationTime ?? new Date(),
    };
    this.nodes.set(node.uid, node);
    return toEntry(node);
  }

  async uploadRevision(
    nodeUid: string,
    source: UploadSource,
    metadata: S3Metadata,
    modificationTime?: Date,
  ): Promise<DriveEntry> {
    const node = this.requireNode(nodeUid);
    node.content = await readAll(source.stream);
    node.metadata = metadata;
    node.modificationTime = modificationTime ?? new Date();
    return toEntry(node);
  }

  async downloadFile(nodeUid: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const node = this.requireNode(nodeUid);
    const bytes = range ? node.content.slice(range.start, range.end + 1) : node.content;
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
  }

  async trash(uid: string): Promise<void> {
    this.removeTree(uid);
  }

  async deletePermanently(uid: string): Promise<void> {
    this.removeTree(uid);
  }

  async copy(uid: string, newParentUid: string, newName?: string): Promise<DriveEntry> {
    const source = this.requireNode(uid);
    const name = newName ?? source.name;
    this.requireUnique(newParentUid, name);
    const node: FakeNode = { ...source, uid: this.nextUid(), parentUid: newParentUid, name };
    this.nodes.set(node.uid, node);
    return toEntry(node);
  }

  async rename(uid: string, name: string): Promise<DriveEntry> {
    const node = this.requireNode(uid);
    if (node.parentUid) {
      this.requireUnique(node.parentUid, name, uid);
    }
    node.name = name;
    return toEntry(node);
  }

  private findChild(parentUid: string, name: string): FakeNode | undefined {
    for (const node of this.nodes.values()) {
      if (node.parentUid === parentUid && node.name === name) {
        return node;
      }
    }
    return undefined;
  }

  private requireUnique(parentUid: string, name: string, exceptUid?: string): void {
    const existing = this.findChild(parentUid, name);
    if (existing && existing.uid !== exceptUid) {
      throw new Error(`Node already exists: ${name}`);
    }
  }

  private requireNode(uid: string): FakeNode {
    const node = this.nodes.get(uid);
    if (!node) {
      throw new Error(`Node not found: ${uid}`);
    }
    return node;
  }

  private removeTree(uid: string): void {
    for (const node of [...this.nodes.values()]) {
      if (node.parentUid === uid) {
        this.removeTree(node.uid);
      }
    }
    this.nodes.delete(uid);
  }

  private nextUid(): string {
    this.counter += 1;
    return `node-${this.counter}`;
  }
}

function toEntry(node: FakeNode): DriveEntry {
  return {
    uid: node.uid,
    ...(node.parentUid ? { parentUid: node.parentUid } : {}),
    name: node.name,
    type: node.type,
    size: node.content.byteLength,
    modificationTime: node.modificationTime,
    ...(node.mediaType ? { mediaType: node.mediaType } : {}),
    metadata: node.metadata,
  };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
