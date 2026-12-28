import { describe, expect, it } from "vitest";

import { formParts } from "./form.ts";
import { formOf } from "./sounds.ts";

// Reading a transcription request's form (Dictation PRD, FR-742).

const sent = async (form: FormData) => {
  const response = new Response(form);
  return {
    type: response.headers.get("content-type") ?? "",
    body: Buffer.from(await response.arrayBuffer()),
  };
};

describe("a multipart form", () => {
  it("is read by its parts' names, bytes as they were", async () => {
    const bytes = Buffer.from([0, 13, 10, 13, 10, 45, 45, 255]);
    const { type, body } = await sent(
      formOf(bytes, { model: "a", prompt: "é" }),
    );
    const parts = formParts(type, body);
    expect(parts?.get("model")?.toString()).toBe("a");
    expect(parts?.get("prompt")?.toString("utf8")).toBe("é");
    expect(parts?.get("file")).toEqual(bytes);
  });

  it("takes an empty part, and a boundary in quotes", () => {
    const body = Buffer.from(
      '--b\r\ncontent-disposition: form-data; name="model"\r\n\r\n\r\n--b--\r\n',
    );
    expect(
      formParts('multipart/form-data; boundary="b"', body)
        ?.get("model")
        ?.toString(),
    ).toBe("");
  });

  it("is refused when it is cut short, has no boundary, or too many parts", async () => {
    const { type, body } = await sent(formOf(Buffer.from("sound")));
    expect(formParts(type, body.subarray(0, -10))).toBeUndefined();
    expect(formParts("multipart/form-data", body)).toBeUndefined();
    expect(formParts(type, Buffer.alloc(0))).toBeUndefined();
    const many = await sent(
      formOf(
        undefined,
        Object.fromEntries(
          Array.from({ length: 21 }, (_, index) => [`f${String(index)}`, "x"]),
        ),
      ),
    );
    expect(formParts(many.type, many.body)).toBeUndefined();
    expect(
      formParts(
        "multipart/form-data; boundary=b",
        Buffer.from("--b\r\nx: y\r\n\r\nvalue\r\n--b--"),
      ),
    ).toBeUndefined();
  });
});
