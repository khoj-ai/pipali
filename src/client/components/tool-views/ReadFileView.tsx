// Formatted read file view for the thoughts section
// Shows file content with line numbers in a scrollable box

import { FileText, Image } from 'lucide-react';
import { imageSrc, parseMultimodalContent } from '../../utils/toolStatus';

interface ReadFileViewProps {
    result: string;
    filePath?: string;
}

export function ReadFileView({ result, filePath }: ReadFileViewProps) {
    // Get display filename from path
    const filename = filePath?.split('/').pop() || 'file';

    // Check for multimodal content (images)
    const multimodal = parseMultimodalContent(result);

    if (multimodal) {
        const imageContent = multimodal.find(c => c.type === 'image');
        const src = imageContent && imageSrc(imageContent);

        return (
            <div className="thought-read">
                <div className="read-file-header"><Image size={12} /> {filename}</div>
                {src && (
                    <div className="read-file-image">
                        <img
                            src={src}
                            alt={filename}
                        />
                    </div>
                )}
            </div>
        );
    }

    // Standard text file content
    const lines = result.split('\n');

    return (
        <div className="thought-read">
            <div className="read-file-header"><FileText size={12} /> {filename}</div>
            <div className="read-file-content">
                {lines.map((line, idx) => (
                    <div key={idx} className="read-file-line">
                        <span className="read-line-num">{idx + 1}</span>
                        <span className="read-line-text">{line}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}
