import {
  IsString,
  IsEnum,
  IsArray,
  IsOptional,
  IsDate,
  IsNumber,
  Min,
  Max,
  MaxLength,
  IsBoolean,
  ValidateNested,
  ArrayMinSize,
  ArrayMaxSize,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { Gender } from '../schemas/profile.schema';

class LocationDto {
  @IsNumber()
  lat: number;

  @IsNumber()
  lng: number;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  country?: string;
}

class PreferencesDto {
  @IsNumber()
  @Min(18)
  @Max(99)
  minAge: number;

  @IsNumber()
  @Min(18)
  @Max(99)
  maxAge: number;

  @IsNumber()
  @Min(1)
  @Max(500)
  maxDistance: number;

  @IsArray()
  @IsEnum(Gender, { each: true })
  genderPreference: Gender[];
}

export class CreateProfileDto {
  @IsString()
  @MaxLength(50)
  name: string;

  @Type(() => Date)
  @IsDate()
  dob: Date;

  @IsEnum(Gender)
  gender: Gender;

  @IsArray()
  @IsEnum(Gender, { each: true })
  interestedIn: Gender[];

  @IsString()
  @IsOptional()
  @MaxLength(500)
  bio?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  interests?: string[];

  @ValidateNested()
  @Type(() => LocationDto)
  @IsOptional()
  location?: LocationDto;

  @ValidateNested()
  @Type(() => PreferencesDto)
  @IsOptional()
  preferences?: PreferencesDto;
}

export class UpdateProfileDto {
  @IsString()
  @MaxLength(50)
  @IsOptional()
  name?: string;

  @IsString()
  @MaxLength(500)
  @IsOptional()
  bio?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  interests?: string[];

  @IsArray()
  @IsEnum(Gender, { each: true })
  @IsOptional()
  interestedIn?: Gender[];

  @ValidateNested()
  @Type(() => LocationDto)
  @IsOptional()
  location?: LocationDto;

  @ValidateNested()
  @Type(() => PreferencesDto)
  @IsOptional()
  preferences?: PreferencesDto;
}

export class UpdateLocationDto {
  @IsNumber()
  lat: number;

  @IsNumber()
  lng: number;

  @IsString()
  @IsOptional()
  city?: string;

  @IsString()
  @IsOptional()
  country?: string;
}

export class ReorderPhotosDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @IsString({ each: true })
  photoOrder: string[]; // storagePaths in desired order
}
