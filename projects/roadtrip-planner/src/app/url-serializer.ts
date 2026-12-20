import { DefaultUrlSerializer, type UrlTree } from '@angular/router';

/**
 * The default serializer throws on a broken percent escape, as in a share link cut off mid-way,
 * and the router then shows the planner. This keeps such a fragment as it is, so that the page it
 * was meant for can say the link is damaged.
 */
export class TolerantUrlSerializer extends DefaultUrlSerializer {
  override parse(url: string): UrlTree {
    try {
      return super.parse(url);
    } catch (error) {
      const hash = url.indexOf('#');
      if (hash < 0) throw error;
      const tree = super.parse(url.slice(0, hash));
      tree.fragment = url.slice(hash + 1);
      return tree;
    }
  }
}
