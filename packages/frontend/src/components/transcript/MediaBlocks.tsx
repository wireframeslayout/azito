import FileChip from './FileChip';
import ImageTiles from './ImageTiles';
import type { MediaBlock } from './transcriptTypes';

const isPicture = (block: MediaBlock) => block.mediaType.startsWith('image/') && block.state !== 'unsupported';

/** The pictures and files of one place in a conversation: the pictures as thumbnails, the rest as chips. */
export default function MediaBlocks({ blocks }: { blocks: MediaBlock[] }) {
  const images = blocks.filter(isPicture);
  const files = blocks.filter((block) => !isPicture(block));
  return (
    <div className="media-blocks">
      {images.length > 0 && <ImageTiles images={images} />}
      {files.map((file, i) => <FileChip key={`${file.mediaId}-${i}`} file={file} />)}
    </div>
  );
}
