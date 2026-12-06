export const wire = Object.freeze({ frame: 1, record: 2, stop: 3, heartbeat: 5, dog: 6, dogStatusRequest: 7,
  ready: 16, button: 17, pcm: 18, recordingEnded: 19, recordingError: 20, emergency: 21, dogStatus: 22,
  trajectoryRequest: 8, trajectoryStatus: 23, personRequest: 9, personResult: 24, personAvailable: 25,
  photoRequest: 10, photoAvailable: 26, photoChunk: 27 });

const magic = Buffer.from([0xa7, 0x4d]);
export const maxPayload = 60000;

export function packet(type, payload = Buffer.alloc(0)) {
  if (payload.length > maxPayload) throw new RangeError('USB 数据包过大');
  const head = Buffer.from([magic[0], magic[1], type, payload.length & 255, payload.length >> 8]);
  return Buffer.concat([head, payload]);
}

export class Decoder {
  pending = Buffer.alloc(0);
  push(chunk) {
    this.pending = Buffer.concat([this.pending, chunk]);
    const messages = [];
    while (this.pending.length) {
      const start = this.pending.indexOf(magic);
      if (start < 0) {
        this.pending = this.pending.at(-1) === magic[0] ? this.pending.subarray(-1) : Buffer.alloc(0);
        break;
      }
      this.pending = this.pending.subarray(start);
      if (this.pending.length < 5) break;
      const length = this.pending.readUInt16LE(3);
      if (length > maxPayload) {
        this.pending = this.pending.subarray(2);
        continue;
      }
      if (this.pending.length < length + 5) break;
      messages.push({ type: this.pending[2], payload: this.pending.subarray(5, 5 + length) });
      this.pending = this.pending.subarray(5 + length);
    }
    return messages;
  }
}

export function wav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
