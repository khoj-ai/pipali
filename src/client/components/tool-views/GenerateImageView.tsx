// Generate image tool result view

import { ExternalLink } from '../ExternalLink';
import { imageSrc, parseMultimodalContent } from '../../utils/toolStatus';

interface GenerateImageViewProps {
    result: string;
}

export function GenerateImageView({ result }: GenerateImageViewProps) {
    const multimodal = parseMultimodalContent(result);
    const imageItem = multimodal?.find(c => c.type === 'image');
    const src = imageItem && imageSrc(imageItem);
    const textContent = multimodal
        ?.filter(c => c.type === 'text').map(c => c.text).filter(Boolean).join('\n')
        || (!src ? result : '');

    // Extract file path from "Generated image saved to: /path/to/file"
    const filePathMatch = textContent.match(/saved to:\s*(\S+)/);
    const filePath = filePathMatch?.[1];

    const imgElement = src ? (
        <img
            src={src}
            alt={textContent || "Generated image"}
            title={textContent || "Generated image"}
        />
    ) : null;

    return (
        <div className="thought-tool-result">
            {imgElement ? (
                <div className="read-file-image">
                    {filePath ? (
                        <ExternalLink href={`file://${filePath}`}>
                            {imgElement}
                        </ExternalLink>
                    ) : imgElement}
                </div>
            ) : textContent ? (
                <div className="tool-result-content">
                    {textContent.split('\n').map((line, idx) => (
                        <div key={idx} className="tool-result-line">{line || '\u00A0'}</div>
                    ))}
                </div>
            ) : null}
        </div>
    );
}
