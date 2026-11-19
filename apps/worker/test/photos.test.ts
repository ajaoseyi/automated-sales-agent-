import { describe, expect, it } from "vitest";
import { extractUrls, jpegUrl, MAX_PHOTOS_PER_TURN, photosTool } from "../src/agent/photos";

const catalog = [
  { label: "Cadillac Escalade", imageIds: ["img-1", "img-2"] },
  { label: "Toyota Prado (2022)", imageIds: ["img-3"] },
];

describe("send_photos", () => {
  it("queues a product's uploaded photos, caption on the first only", () => {
    const r = photosTool(catalog, { allowUrls: false }).run({ product: "cadillac escalade" }, { seenUrls: new Set() });
    expect(r.ok).toBe(true);
    expect(r.images).toEqual([
      { kind: "stored", imageId: "img-1", caption: "Cadillac Escalade" },
      { kind: "stored", imageId: "img-2", caption: "" },
    ]);
  });

  it("rejects unknown products and lists the ones with photos", () => {
    const r = photosTool(catalog, { allowUrls: false }).run({ product: "Lambo" }, { seenUrls: new Set() });
    expect(r.ok).toBe(false);
    expect(r.text).toContain("Toyota Prado (2022)");
  });

  it("only accepts URLs a lookup tool returned this turn", () => {
    const tool = photosTool([], { allowUrls: true });
    const seen = new Set(["https://cdn.carlot.example/escalade.jpg"]);
    expect(tool.run({ image_urls: ["https://evil.example/x.jpg"] }, { seenUrls: seen }).ok).toBe(false);
    const ok = tool.run({ image_urls: ["https://cdn.carlot.example/escalade.jpg"], caption: "Escalade" }, { seenUrls: seen });
    expect(ok.images).toEqual([{ kind: "link", url: "https://cdn.carlot.example/escalade.jpg", caption: "Escalade" }]);
  });

  it("hides image_urls when there are no lookup tools", () => {
    const tool = photosTool(catalog, { allowUrls: false });
    expect(Object.keys((tool.spec.parameters as { properties: object }).properties)).not.toContain("image_urls");
    expect(tool.run({ image_urls: ["https://a.example/x.jpg"] }, { seenUrls: new Set(["https://a.example/x.jpg"]) }).ok).toBe(false);
  });

  it("caps photos per turn across calls", () => {
    const many = [{ label: "Bus", imageIds: ["a", "b", "c", "d"] }];
    const tool = photosTool(many, { allowUrls: false });
    expect(tool.run({ product: "Bus" }, { seenUrls: new Set() }).images).toHaveLength(4);
    expect(tool.run({ product: "Bus" }, { seenUrls: new Set() }).images).toHaveLength(MAX_PHOTOS_PER_TURN - 4);
    expect(tool.run({ product: "Bus" }, { seenUrls: new Set() }).ok).toBe(false);
  });
});

describe("jpegUrl", () => {
  it("pins Cloudinary auto-format to JPEG", () => {
    expect(jpegUrl("https://res.cloudinary.com/df52haqxs/image/upload/f_auto,q_auto,w_1280/lotline/rentals/lexus-gx460-side")).toBe(
      "https://res.cloudinary.com/df52haqxs/image/upload/f_jpg,q_auto,w_1280/lotline/rentals/lexus-gx460-side",
    );
    expect(jpegUrl("https://res.cloudinary.com/x/image/upload/v1712/cars/a.webp")).toBe("https://res.cloudinary.com/x/image/upload/f_jpg/v1712/cars/a.webp");
  });

  it("pins Unsplash auto=format to JPEG", () => {
    const out = new URL(jpegUrl("https://images.unsplash.com/photo-1?w=1280&q=70&auto=format&fit=crop"));
    expect(out.searchParams.get("fm")).toBe("jpg");
    expect(out.searchParams.has("auto")).toBe(false);
  });

  it("leaves other hosts alone", () => {
    expect(jpegUrl("https://cdn.example.com/a.jpg?x=1")).toBe("https://cdn.example.com/a.jpg?x=1");
  });

  it("is applied to URLs the model sends", () => {
    const url = "https://res.cloudinary.com/d/image/upload/f_auto,w_1280/car";
    const r = photosTool([], { allowUrls: true }).run({ image_urls: [url] }, { seenUrls: new Set([url]) });
    expect(r.images?.[0]).toMatchObject({ url: "https://res.cloudinary.com/d/image/upload/f_jpg,w_1280/car" });
  });
});

describe("extractUrls", () => {
  it("pulls https URLs out of JSON and prose", () => {
    expect(extractUrls('{"photos":["https://cdn.x.com/a.jpg","https://cdn.x.com/b.png"]}')).toEqual(["https://cdn.x.com/a.jpg", "https://cdn.x.com/b.png"]);
    expect(extractUrls("See https://x.com/p/1.jpg. Also http://insecure.com/a.jpg")).toEqual(["https://x.com/p/1.jpg"]);
  });
});
