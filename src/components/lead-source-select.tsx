"use client";

import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LEAD_SOURCES, SOCIAL_PLATFORMS } from "@/lib/lead-source";

/**
 * Lead-source picker shared by the client-creation forms and the client file.
 * Social Media asks for the platform, Other takes optional free text; both land
 * in `detail`. Picking a different source clears the detail.
 */
export function LeadSourceSelect({
  source,
  detail,
  onChange,
  inputClassName,
  disabled,
}: {
  source: string;
  detail: string;
  onChange: (source: string, detail: string) => void;
  inputClassName?: string;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2">
      <Select value={source} onValueChange={(value) => onChange(value, "")} disabled={disabled}>
        <SelectTrigger id="lead_source" aria-label="Lead source" className={inputClassName}>
          <SelectValue placeholder="Select a lead source" />
        </SelectTrigger>
        <SelectContent>
          {LEAD_SOURCES.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {source === "social_media" && (
        <Select value={detail} onValueChange={(value) => onChange(source, value)} disabled={disabled}>
          <SelectTrigger aria-label="Social media platform" className={inputClassName}>
            <SelectValue placeholder="Which platform?" />
          </SelectTrigger>
          <SelectContent>
            {SOCIAL_PLATFORMS.map((platform) => (
              <SelectItem key={platform} value={platform}>
                {platform}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {source === "other" && (
        <Input
          aria-label="Describe the lead source"
          value={detail}
          onChange={(e) => onChange(source, e.target.value)}
          placeholder="Describe the source (optional)"
          maxLength={200}
          className={inputClassName}
          disabled={disabled}
        />
      )}
    </div>
  );
}
